package trackers

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"strconv"
	"sync"
	"time"
)

type reference struct {
	tmdbID, categoryID int64
}

type referenceKey struct {
	kind string
	id   int64
	base string
}

type cachedReference struct {
	value   *reference
	checked time.Time
}

func (entry cachedReference) fresh(now time.Time) bool {
	lifetime := time.Hour
	if entry.value != nil {
		lifetime *= 24 * 7
	}
	return !entry.checked.IsZero() && now.Sub(entry.checked) < lifetime
}

type referenceLookup struct {
	result *reference
	done   chan struct{}
}

type mediaMatches struct {
	service  *Service
	db       *sql.DB
	findTMDB func(context.Context, int64) (int64, error)

	mu      sync.Mutex
	cached  map[referenceKey]cachedReference
	pending map[referenceKey]*referenceLookup
}

func newMediaMatches(service *Service, database *sql.DB, provider func(context.Context, int64) (int64, error)) (*mediaMatches, error) {
	if database != nil {
		_, err := database.Exec(`
			CREATE TABLE IF NOT EXISTS unit3d_media_matches (
				kind TEXT NOT NULL, provider_id INTEGER NOT NULL, tracker_base TEXT NOT NULL,
				tmdb_id INTEGER, category_id INTEGER, checked_at INTEGER NOT NULL,
				PRIMARY KEY (kind, provider_id, tracker_base)
			)
		`)
		if err != nil {
			return nil, errors.New("Could not initialize UNIT3D media associations.")
		}
	}
	return &mediaMatches{
		service: service, db: database, findTMDB: provider,
		cached: make(map[referenceKey]cachedReference), pending: make(map[referenceKey]*referenceLookup),
	}, nil
}

func keyFor(site *site, target Target) referenceKey {
	if target.TVDBID > 0 && target.Kind != "movie" {
		return referenceKey{kind: "show", id: target.TVDBID, base: site.base.String()}
	}
	if target.TMDBID > 0 && (target.Kind == "movie" || target.Kind == "torrent" || target.Kind == "cross-seed") {
		return referenceKey{kind: "movie", id: target.TMDBID, base: site.base.String()}
	}
	return referenceKey{}
}

func (matches *mediaMatches) cachedReference(ctx context.Context, key referenceKey) cachedReference {
	matches.mu.Lock()
	cached, ok := matches.cached[key]
	matches.mu.Unlock()
	if ok || matches.db == nil || key.id == 0 {
		return cached
	}
	var tmdb, category sql.NullInt64
	var checked int64
	err := matches.db.QueryRowContext(ctx, `
		SELECT tmdb_id, category_id, checked_at FROM unit3d_media_matches
		WHERE kind=? AND provider_id=? AND tracker_base=?
	`, key.kind, key.id, key.base).Scan(&tmdb, &category, &checked)
	if err != nil {
		return cachedReference{}
	}
	cached = cachedReference{checked: time.UnixMilli(checked)}
	if tmdb.Int64 > 0 {
		cached.value = &reference{tmdbID: tmdb.Int64, categoryID: category.Int64}
	}
	return cached
}

func (matches *mediaMatches) resolve(ctx context.Context, site *site, target Target) *reference {
	key := keyFor(site, target)
	if key.id == 0 {
		return nil
	}
	cached := matches.cachedReference(ctx, key)
	if cached.fresh(time.Now()) {
		return cached.value
	}
	matches.mu.Lock()
	if fresh, exists := matches.cached[key]; exists && fresh.fresh(time.Now()) {
		matches.mu.Unlock()
		return fresh.value
	}
	if pending := matches.pending[key]; pending != nil {
		matches.mu.Unlock()
		select {
		case <-pending.done:
			return pending.result
		case <-ctx.Done():
			return cached.value
		}
	}
	pending := &referenceLookup{done: make(chan struct{})}
	matches.pending[key] = pending
	matches.mu.Unlock()

	value, err := matches.find(ctx, site, key, target)
	if err == nil {
		matches.save(ctx, key, value)
	} else {
		value = cached.value
	}
	matches.mu.Lock()
	pending.result = value
	delete(matches.pending, key)
	close(pending.done)
	matches.mu.Unlock()
	return value
}

func (matches *mediaMatches) save(ctx context.Context, key referenceKey, value *reference) {
	checked := time.Now()
	if matches.db != nil {
		var id, category sql.NullInt64
		if value != nil {
			id = sql.NullInt64{Int64: value.tmdbID, Valid: value.tmdbID > 0}
			category = sql.NullInt64{Int64: value.categoryID, Valid: value.categoryID > 0}
		}
		if _, err := matches.db.ExecContext(ctx, `
			INSERT INTO unit3d_media_matches (kind, provider_id, tracker_base, tmdb_id, category_id, checked_at)
			VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT (kind, provider_id, tracker_base) DO UPDATE SET
				tmdb_id=excluded.tmdb_id, category_id=excluded.category_id, checked_at=excluded.checked_at
		`, key.kind, key.id, key.base, id, category, checked.UnixMilli()); err != nil {
			matches.service.logger.WarnContext(ctx, "Could not persist tracker association", "search", traceID(ctx), "kind", key.kind)
		}
	}
	matches.mu.Lock()
	defer matches.mu.Unlock()
	if len(matches.cached) >= 2048 {
		for oldest := range matches.cached {
			delete(matches.cached, oldest)
			break
		}
	}
	matches.cached[key] = cachedReference{value: value, checked: checked}
}

func (matches *mediaMatches) find(ctx context.Context, site *site, key referenceKey, target Target) (*reference, error) {
	query := unit3DQuery{perPage: 100}
	if target.TMDBID > 0 {
		query.criteria.TMDBID = target.TMDBID
	} else {
		query.criteria.TVDBID = target.TVDBID
	}
	results, err := matches.service.filter(ctx, site, query, pagePosition{page: 1, count: 1})
	if err != nil {
		return nil, err
	}
	value := mediaEvidence(results.items, key, query.criteria.TMDBID)
	if value != nil || key.kind == "movie" || query.criteria.TMDBID > 0 || matches.findTMDB == nil {
		return value, nil
	}
	id, err := matches.findTMDB(ctx, key.id)
	if err != nil || id <= 0 {
		return nil, err
	}
	query.criteria = Criteria{TMDBID: id}
	results, err = matches.service.filter(ctx, site, query, pagePosition{page: 1, count: 1})
	if err != nil {
		return nil, err
	}
	return mediaEvidence(results.items, key, id), nil
}

func mediaEvidence(items []item, key referenceKey, tmdb int64) *reference {
	ids, categories := map[int64]bool{}, map[int64]bool{}
	for _, item := range items {
		fields := item.Attributes
		id := positive(fields["tmdb_id"])
		if id == 0 || tmdb != 0 && id != tmdb {
			continue
		}
		category := readString(fields["category"])
		tvdb := positive(fields["tvdb_id"])
		if key.kind == "movie" && (tvdb != 0 || tvCategory.MatchString(category)) ||
			key.kind == "show" && (movieCategory.MatchString(category) || (tvdb != key.id && !(tmdb != 0 && tvdb == 0 && tvCategory.MatchString(category)))) {
			continue
		}
		ids[id] = true
		if categoryID := positive(fields["category_id"]); categoryID != 0 {
			categories[categoryID] = true
		}
	}
	if len(ids) != 1 {
		return nil
	}
	value := &reference{}
	for id := range ids {
		value.tmdbID = id
	}
	if len(categories) == 1 {
		for category := range categories {
			value.categoryID = category
		}
	}
	return value
}

func (service *Service) MediaLinks(ctx context.Context, target Target) []MediaLink {
	return service.mediaLinks(ctx, target, true)
}

func (service *Service) CachedMediaLinks(ctx context.Context, target Target) []MediaLink {
	return service.mediaLinks(ctx, target, false)
}

func (service *Service) mediaLinks(ctx context.Context, target Target, refresh bool) []MediaLink {
	links := make([]MediaLink, len(service.sites))
	var group sync.WaitGroup
	for index, site := range service.sites {
		group.Go(func() {
			var value *reference
			if refresh {
				value = service.matches.resolve(ctx, site, target)
			} else {
				value = service.matches.cachedReference(ctx, keyFor(site, target)).value
			}
			if value == nil {
				return
			}
			address := site.base.ResolveReference(&url.URL{Path: "torrents"})
			if value.categoryID > 0 {
				suffix := strconv.FormatInt(value.categoryID, 10) + "." + strconv.FormatInt(value.tmdbID, 10)
				address = site.base.ResolveReference(&url.URL{Path: "torrents/similar/" + suffix})
			} else {
				address.RawQuery = url.Values{"tmdbId": {strconv.FormatInt(value.tmdbID, 10)}}.Encode()
			}
			links[index] = MediaLink{Tracker: site.name, URL: address.String(), TMDBID: value.tmdbID, CategoryID: value.categoryID}
		})
	}
	group.Wait()
	found := links[:0]
	for _, link := range links {
		if link.Tracker != "" {
			found = append(found, link)
		}
	}
	return found
}
