// Package search serves QWB's grouped search over its indexed library and torrent snapshot.
package search

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

const (
	maxQueryLength  = 200
	resultsPerGroup = 5
	patternDeadline = 1500 * time.Millisecond
)

var groupOrder = []string{"movie", "show", "episode", "torrent"}

type Entry struct {
	Result          map[string]any
	fields          []string
	normalizedTitle string
	searchText      string
}

// NewEntry prepares one result for repeated literal and regex searches.
// The result and fields are read-only after indexing.
func NewEntry(result map[string]any, fields []string) Entry {
	title, _ := result["title"].(string)
	fields = append([]string{title}, fields...)
	return Entry{
		Result: result, fields: fields, normalizedTitle: normalize(title),
		searchText: " " + normalize(strings.Join(fields, " • ")) + " ",
	}
}

// EntryBuilder reuses normalized fields while constructing one library snapshot.
// In particular, every episode of a show includes the same titles and aliases.
type EntryBuilder struct {
	normalizedFields map[string]string
}

func (b *EntryBuilder) normalize(value string) string {
	if cached, ok := b.normalizedFields[value]; ok {
		return cached
	}
	if b.normalizedFields == nil {
		b.normalizedFields = make(map[string]string)
	}
	text := normalize(value)
	b.normalizedFields[value] = text
	return text
}

func (b *EntryBuilder) Entry(result map[string]any, fields []string) Entry {
	title, _ := result["title"].(string)
	fields = append([]string{title}, fields...)
	var text strings.Builder
	text.WriteByte(' ')
	for _, field := range fields {
		if normalized := b.normalize(field); normalized != "" {
			text.WriteString(normalized)
			text.WriteByte(' ')
		}
	}
	return Entry{Result: result, fields: fields, normalizedTitle: b.normalize(title), searchText: text.String()}
}

type Sources struct {
	Library  func(context.Context) ([]Entry, error)
	Torrents func(context.Context) ([]Entry, error)
}

type Service struct {
	sources  Sources
	patterns chan struct{}
}

type Group struct {
	Kind    string           `json:"kind"`
	Total   int              `json:"total"`
	Results []map[string]any `json:"results"`
}

type Response struct {
	Groups      []Group  `json:"groups"`
	Unavailable []string `json:"unavailable"`
}

type requestError struct {
	status  int
	message string
}

func (e requestError) Error() string { return e.message }

var invalidQuery = requestError{http.StatusBadRequest, "Enter a search of up to 200 characters."}

func New(sources Sources) *Service {
	return &Service{sources: sources, patterns: make(chan struct{}, 2)}
}

func (s *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/search/v1", s.serveSearch)
	return mux
}

func (s *Service) serveSearch(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	params, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(params["q"]) > 1 {
		writeError(w, invalidQuery)
		return
	}
	response, err := s.Search(r.Context(), params.Get("q"))
	if r.Context().Err() != nil {
		return
	}
	if err != nil {
		var invalid requestError
		if !errors.As(err, &invalid) {
			invalid = requestError{http.StatusInternalServerError, "Could not search QWB."}
		}
		writeError(w, invalid)
		return
	}
	_ = json.NewEncoder(w).Encode(response)
}

func writeError(w http.ResponseWriter, err requestError) {
	w.WriteHeader(err.status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": err.message})
}

func (s *Service) Search(ctx context.Context, query string) (Response, error) {
	response := Response{Groups: []Group{}, Unavailable: []string{}}
	if queryTooLong(query) {
		return response, invalidQuery
	}
	query = strings.TrimSpace(query)
	if query == "" || query == "/" {
		return response, nil
	}
	pattern, err := CompilePattern(query)
	if err != nil {
		return response, requestError{http.StatusBadRequest, err.Error()}
	}
	if pattern != nil {
		select {
		case s.patterns <- struct{}{}:
			defer func() { <-s.patterns }()
		default:
			return response, requestError{http.StatusTooManyRequests, "Search is busy. Try again."}
		}
	}
	library := loadSource(ctx, s.sources.Library)
	torrents := loadSource(ctx, s.sources.Torrents)
	var indexed sourceResult[[]Entry]
	var torrentEntries sourceResult[[]Entry]
	select {
	case indexed = <-library:
	case <-ctx.Done():
		return response, ctx.Err()
	}
	select {
	case torrentEntries = <-torrents:
	case <-ctx.Done():
		return response, ctx.Err()
	}
	if indexed.err != nil {
		response.Unavailable = append(response.Unavailable, "library")
	}
	if torrentEntries.err != nil {
		response.Unavailable = append(response.Unavailable, "torrents")
	}
	rank := newLiteralRank(query)
	if pattern != nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, patternDeadline)
		defer cancel()
		rank = pattern.rank
	}
	groups, err := rankedGroups(ctx, rank, indexed.value, torrentEntries.value)
	if pattern != nil && (errors.Is(err, ErrPatternTimeout) || errors.Is(err, context.DeadlineExceeded)) {
		return response, requestError{http.StatusUnprocessableEntity, "This regular expression took too long to evaluate."}
	}
	response.Groups = groups
	return response, err
}

func queryTooLong(query string) bool {
	// JavaScript's length limit counts UTF-16 code units.
	count := 0
	for _, r := range query {
		count++
		if r > 0xffff {
			count++
		}
		if count > maxQueryLength {
			return true
		}
	}
	return false
}

type sourceResult[T any] struct {
	value T
	err   error
}

func loadSource[T any](ctx context.Context, load func(context.Context) (T, error)) <-chan sourceResult[T] {
	result := make(chan sourceResult[T], 1)
	if load == nil {
		result <- sourceResult[T]{err: errors.New("search source unavailable")}
		return result
	}
	go func() {
		value, err := load(ctx)
		if err != nil {
			var zero T
			value = zero
		}
		result <- sourceResult[T]{value, err}
	}()
	return result
}

type rankEntry func(context.Context, Entry) (int, error)

type rankedResult struct {
	score  int
	title  string
	key    string
	result map[string]any
}

type rankedGroup struct {
	total int
	top   []rankedResult
}

func (candidate rankedResult) precedes(other rankedResult, sorter *collate.Collator) bool {
	if candidate.score != other.score {
		return candidate.score > other.score
	}
	order := sorter.CompareString(candidate.title, other.title)
	return order < 0 || (order == 0 && candidate.key < other.key)
}

func (group *rankedGroup) add(candidate rankedResult, sorter *collate.Collator) {
	group.total++
	index := len(group.top)
	// Most matches lose to the lowest-ranked result and need only one comparison.
	for index > 0 && candidate.precedes(group.top[index-1], sorter) {
		index--
	}
	if index >= resultsPerGroup {
		return
	}
	if len(group.top) < resultsPerGroup {
		group.top = append(group.top, rankedResult{})
	}
	copy(group.top[index+1:], group.top[index:])
	group.top[index] = candidate
}

func rankedGroups(ctx context.Context, rank rankEntry, sources ...[]Entry) ([]Group, error) {
	groups := make(map[string]*rankedGroup, len(groupOrder))
	sorter := collate.New(language.Und)
	add := func(entry Entry) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		score, err := rank(ctx, entry)
		if err != nil || score == 0 {
			return err
		}
		kind, _ := entry.Result["kind"].(string)
		title, _ := entry.Result["title"].(string)
		group := groups[kind]
		if group == nil {
			group = &rankedGroup{}
			groups[kind] = group
		}
		key, _ := entry.Result["hash"].(string)
		group.add(rankedResult{score: score, title: title, key: key, result: entry.Result}, sorter)
		return nil
	}
	for _, entries := range sources {
		for _, entry := range entries {
			if err := add(entry); err != nil {
				return nil, err
			}
		}
	}
	result := make([]Group, 0, len(groups))
	for _, kind := range groupOrder {
		if group := groups[kind]; group != nil {
			results := make([]map[string]any, 0, len(group.top))
			for _, entry := range group.top {
				results = append(results, entry.result)
			}
			result = append(result, Group{kind, group.total, results})
		}
	}
	return result, nil
}
