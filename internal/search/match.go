package search

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/dlclark/regexp2"
	"golang.org/x/text/unicode/norm"
)

var (
	episodeCode       = regexp.MustCompile(`(?:s([0-9]{1,4})((?:[ ._-]*e[0-9]{1,4})+)|([0-9]{1,4})x([0-9]{1,4}))(?:v[0-9]{1,3})?`)
	episodePart       = regexp.MustCompile(`e([0-9]+)`)
	episodeTerm       = regexp.MustCompile(`^s[0-9]{1,4}e[0-9]{1,4}$`)
	validFlags        = regexp.MustCompile(`^[dgimsuvy]*$`)
	errPattern        = errors.New("Enter a valid regular expression.")
	ErrPatternTimeout = errors.New("regular expression deadline exceeded")
)

const patternMatchLimit = 100 * time.Millisecond

type Pattern struct {
	linear   *regexp.Regexp
	fallback *regexp2.Regexp
	sticky   bool
}

// CompilePattern reads QWB's slash-prefixed search syntax, or returns nil for literal text.
func CompilePattern(query string) (*Pattern, error) {
	if !strings.HasPrefix(query, "/") {
		return nil, nil
	}
	source, flags := patternSource(query)
	if strings.Contains(flags, "u") && strings.Contains(flags, "v") {
		return nil, errPattern
	}
	var linearFlags strings.Builder
	options := regexp2.RegexOptions(regexp2.ECMAScript)
	for i, flag := range flags {
		if strings.ContainsRune(flags[:i], flag) {
			return nil, errPattern
		}
		switch flag {
		case 'i':
			linearFlags.WriteRune(flag)
			options |= regexp2.IgnoreCase
		case 'm':
			linearFlags.WriteRune(flag)
			options |= regexp2.Multiline
		case 's':
			linearFlags.WriteRune(flag)
			options |= regexp2.Singleline
		case 'u', 'v':
			options |= regexp2.Unicode
		}
	}
	compatible, err := regexp2.Compile(source, options)
	if err != nil {
		return nil, errPattern
	}
	sticky := strings.Contains(flags, "y")
	linearSource := source
	if sticky {
		linearSource = `\A(?:` + source + `)`
	}
	if linearFlags.Len() > 0 {
		linearSource = "(?" + linearFlags.String() + ")" + linearSource
	}
	if compiled, err := regexp.Compile(linearSource); err == nil {
		return &Pattern{linear: compiled}, nil
	}
	compatible.MatchTimeout = patternMatchLimit
	return &Pattern{fallback: compatible, sticky: sticky}, nil
}

func patternSource(query string) (string, string) {
	last := strings.LastIndexByte(query, '/')
	if last > 0 && validFlags.MatchString(query[last+1:]) {
		escapes := 0
		for i := last - 1; i >= 0 && query[i] == '\\'; i-- {
			escapes++
		}
		if escapes%2 == 0 {
			flags := query[last+1:]
			if flags == "" {
				flags = "i"
			}
			return query[1:last], flags
		}
	}
	return query[1:], "i"
}

// Match applies the pattern within the caller's query deadline and the fallback's match deadline.
func (p *Pattern) Match(ctx context.Context, text string) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if p.linear != nil {
		return p.linear.MatchString(text), ctx.Err()
	}
	match, err := p.fallback.FindStringMatch(text)
	if err != nil {
		return false, ErrPatternTimeout
	}
	return match != nil && (!p.sticky || match.Index == 0), ctx.Err()
}

func (p *Pattern) rank(ctx context.Context, entry Entry) (int, error) {
	for _, field := range entry.fields {
		matched, err := p.Match(ctx, field)
		if err != nil {
			return 0, err
		}
		if matched {
			return 1, nil
		}
	}
	return 0, nil
}

func normalize(value string) string {
	value = strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Diacritic, r) {
			return -1
		}
		return unicode.ToLower(r)
	}, norm.NFD.String(value))
	value = normalizeEpisodeCodes(value)
	return strings.Join(strings.FieldsFunc(value, func(r rune) bool { return !wordRune(r) }), " ")
}

func wordRune(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsNumber(r)
}

func normalizeEpisodeCodes(value string) string {
	var out strings.Builder
	last := 0
	for _, match := range episodeCode.FindAllStringSubmatchIndex(value, -1) {
		left, _ := utf8.DecodeLastRuneInString(value[:match[0]])
		right, _ := utf8.DecodeRuneInString(value[match[1]:])
		if wordRune(left) || wordRune(right) {
			continue
		}
		out.WriteString(value[last:match[0]])
		last = match[1]
		if match[2] == -1 {
			out.WriteString(episodeToken(value[match[6]:match[7]], value[match[8]:match[9]]))
			continue
		}
		season := value[match[2]:match[3]]
		for i, episode := range episodePart.FindAllStringSubmatch(value[match[4]:match[5]], -1) {
			if i > 0 {
				out.WriteByte(' ')
			}
			out.WriteString(episodeToken(season, episode[1]))
		}
	}
	if last == 0 {
		return value
	}
	out.WriteString(value[last:])
	return out.String()
}

func episodeToken(season, episode string) string {
	season = strings.TrimLeft(season, "0")
	episode = strings.TrimLeft(episode, "0")
	if season == "" {
		season = "0"
	}
	if episode == "" {
		episode = "0"
	}
	return "s" + season + "e" + episode
}

func newLiteralRank(query string) rankEntry {
	needle := normalize(query)
	words := strings.Fields(needle)
	counts := make(map[string]int, len(words))
	for _, word := range words {
		counts[word]++
	}
	repeated := make(map[string]int)
	terms := make([]string, 0, len(counts))
	for word, count := range counts {
		if count > 1 {
			repeated[word] = count
		}
		if count > 1 || episodeTerm.MatchString(word) {
			word = " " + word + " "
		}
		terms = append(terms, word)
	}
	return func(_ context.Context, entry Entry) (int, error) {
		if needle == "" {
			return 0, nil
		}
		for _, term := range terms {
			if !strings.Contains(entry.searchText, term) {
				return 0, nil
			}
		}
		if len(repeated) > 0 && !containsRepeatedWords(entry.fields, repeated) {
			return 0, nil
		}
		switch {
		case entry.normalizedTitle == needle:
			return 4, nil
		case strings.HasPrefix(entry.normalizedTitle, needle):
			return 3, nil
		case strings.Contains(entry.normalizedTitle, needle):
			return 2, nil
		default:
			return 1, nil
		}
	}
}

func containsRepeatedWords(fields []string, counts map[string]int) bool {
	for _, field := range fields {
		words := strings.Fields(normalize(field))
		matches := true
		for word, count := range counts {
			actual := 0
			for _, current := range words {
				if current == word {
					actual++
				}
			}
			if actual < count {
				matches = false
				break
			}
		}
		if matches {
			return true
		}
	}
	return false
}
