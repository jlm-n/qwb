package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/jlm-n/qwb/internal/animez"
	"github.com/jlm-n/qwb/internal/c411"
	"github.com/jlm-n/qwb/internal/config"
	"github.com/jlm-n/qwb/internal/discovery"
	"github.com/jlm-n/qwb/internal/downloadqueue"
	"github.com/jlm-n/qwb/internal/library"
	"github.com/jlm-n/qwb/internal/monitoring"
	"github.com/jlm-n/qwb/internal/patreon"
	"github.com/jlm-n/qwb/internal/providers"
	"github.com/jlm-n/qwb/internal/qbittorrent"
	"github.com/jlm-n/qwb/internal/search"
	"github.com/jlm-n/qwb/internal/trackers"
	"github.com/jlm-n/qwb/internal/web"
	"github.com/jlm-n/qwb/internal/youtube"
)

type nativeServices struct {
	library            *library.Service
	youtube            *youtube.Service
	patreon            *patreon.Service
	monitor            *monitoring.Service
	live               *qbittorrent.Live
	options            web.Options
	trackerSearch      *library.TrackerSearch
	cancelSearchWarmup context.CancelFunc
}

func openNative(ctx context.Context, cfg config.Config, sample bool) (*nativeServices, error) {
	s := new(nativeServices)
	var client *qbittorrent.Client
	if cfg.QBittorrentURL != "" || cfg.QBittorrentToken != "" {
		var err error
		client, err = qbittorrent.NewClientWithTimeout(cfg.QBittorrentURL, cfg.QBittorrentToken, cfg.QBittorrentTimeout)
		if err != nil {
			return nil, err
		}
	}
	var inventoryPath string
	var discoverCatalog discovery.Catalog
	inventoryIntervals := library.InventoryRefreshIntervals{
		Movies: cfg.MoviesScanInterval, TVShows: cfg.TVShowsScanInterval, Torrents: cfg.TorrentScanInterval,
	}
	metadata, err := providers.New(providers.Options{
		TMDBToken: cfg.TMDBToken, ReleaseRegion: cfg.TMDBRegion, TVDBKey: cfg.TVDBKey, TVDBPin: cfg.TVDBPin,
	})
	if err != nil {
		return nil, err
	}
	var c411Client *c411.Client
	if cfg.C411Token != "" {
		c411Client, err = c411.New(c411.Options{Token: cfg.C411Token})
		if err != nil {
			return nil, err
		}
	}
	var animeZClient *animez.Client
	if cfg.AnimeZUsername != "" || cfg.AnimeZPassword != "" || cfg.AnimeZPID != "" {
		animeZClient, err = animez.New(animez.Options{
			Username: cfg.AnimeZUsername, Password: cfg.AnimeZPassword, PID: cfg.AnimeZPID,
		})
		if err != nil {
			return nil, err
		}
	}
	if cfg.LibraryEnabled {
		analysis := library.MediaAnalysisOptions{
			Movies:  library.MediaPath{LocalPath: cfg.MoviesDir, TorrentPath: cfg.MoviesTorrentPath, Marker: cfg.MoviesMarker},
			TVShows: library.MediaPath{LocalPath: cfg.TVShowsDir, TorrentPath: cfg.TVShowsTorrentPath, Marker: cfg.TVShowsMarker},
		}
		if cfg.LibraryMappings != "" {
			if err := json.Unmarshal([]byte(cfg.LibraryMappings), &analysis.Mappings); err != nil {
				return nil, fmt.Errorf("QWB_LIBRARY_PATH_MAPPINGS must contain a JSON array of mappings")
			}
		}
		inventory := library.InventoryRefreshOptions{
			Intervals: inventoryIntervals, QBittorrentURL: cfg.QBittorrentURL,
		}
		deletion := library.DeletionOptions{Owner: trackerOwner}
		var relocation library.ShowRelocationOptions
		var torrentMatchComment func(context.Context, string) (string, error)
		if client != nil {
			analysis.TorrentMember = client.Member
			inventory.ReadTorrents = client.Inventory
			torrentMatchComment = client.TorrentComment
			deletion.List, deletion.Remove = client.ListEntries, client.RemoveEntries
			relocation = library.ShowRelocationOptions{Owner: trackerOwner, Find: client.TorrentByHash, SetLocation: client.SetTorrentLocation}
		}
		names := make([]string, len(cfg.Unit3D))
		for i, site := range cfg.Unit3D {
			names[i] = site.Name
		}
		if c411Client != nil {
			names = append(names, "C411")
		}
		if animeZClient != nil {
			names = append(names, "AnimeZ")
		}
		catalog, err := library.Open(cfg.LibraryDatabase, library.Options{
			Writable: true, TMDB: cfg.TMDBToken != "", TVDB: cfg.TVDBKey != "",
			TVShowsRoot: cfg.TVShowsDir, MediaAnalysis: analysis, Providers: metadata,
			TrackerNames: names, TrackerSearch: len(names) != 0, CrossSeed: len(cfg.Unit3D) != 0 && client != nil, InventoryRefresh: inventory, Deletion: deletion, Relocation: relocation,
			TorrentMatchComment: torrentMatchComment,
			TMDBRefreshInterval: cfg.TMDBRefreshInterval, TVDBRefreshInterval: cfg.TVDBRefreshInterval,
		})
		if err != nil {
			return nil, err
		}
		s.library = catalog
		if sample {
			catalog.StartInventoryRefresh()
			catalog.StartMetadataRefresh()
		}
		inventoryPath = cfg.LibraryDatabase
		discoverCatalog = catalog
		s.options.Library = catalog.Handler()
	}
	discover, err := discovery.New(discovery.Options{TMDB: metadata.TMDBClient(), ReleaseRegion: cfg.TMDBRegion, Catalog: discoverCatalog})
	if err != nil {
		s.close()
		return nil, err
	}
	s.options.Discover = discover.Handler()

	var sources search.Sources
	if s.library != nil {
		sources.Library = s.library.SearchEntries
		if sample {
			warmup, cancel := context.WithCancel(ctx)
			s.cancelSearchWarmup = cancel
			go func() {
				_, _ = s.library.SearchEntries(warmup)
			}()
		}
	}
	if client != nil {
		var err error
		torrentIndex := new(search.TorrentIndex)
		sources.Torrents = torrentIndex.Entries
		var recordMonitoring func(qbittorrent.MainData, time.Time, error)
		options := qbittorrent.LiveOptions{
			Interval: cfg.PollInterval,
			Observe: func(data qbittorrent.MainData, at time.Time, err error) {
				torrentIndex.Observe(data, err)
				if recordMonitoring != nil {
					recordMonitoring(data, at, err)
				}
			},
		}
		if sample {
			options.IdleInterval, options.ActiveWindow = cfg.IdlePollInterval, cfg.ActiveWindow
			s.monitor, err = monitoring.Open(monitoring.Options{
				DatabasePath: cfg.MonitoringDatabase, InventoryPath: inventoryPath,
				MoviesDir: cfg.MoviesDir, TVShowsDir: cfg.TVShowsDir, MountsJSON: cfg.MonitoringMounts,
				QBittorrentURL: cfg.QBittorrentURL, MaxSampleGap: max(cfg.PollInterval, cfg.IdlePollInterval) + 5*time.Second,
				InventoryRefresh: inventoryIntervals,
			})
			if err != nil {
				slog.Error("Could not open Monitoring storage", "error", err)
				s.options.Monitoring = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusServiceUnavailable)
					_, _ = fmt.Fprint(w, `{"error":"Monitoring storage is unavailable. Check the QWB server logs."}`)
				})
			} else {
				s.options.Monitoring = s.monitor.Handler()
				recordMonitoring = monitorPolls(s.monitor)
			}
		}
		s.live = client.Live(ctx, options)
		s.options.Torrents = s.live.Handler()
	}
	if s.library != nil {
		var source library.TrackerSource
		if s.live != nil {
			source = s.live
		}
		s.trackerSearch, err = s.library.NewTrackerSearch(trackers.Options{
			Unit3D: cfg.Unit3D, C411: c411Client, AnimeZ: animeZClient, Logger: slog.Default(), FindSeriesTMDBID: metadata.ShowTMDBID,
		}, trackerOwner, source)
		if err != nil {
			s.close()
			return nil, err
		}
		trackersHandler, catalog := s.trackerSearch.Handler(), s.options.Library
		mux := http.NewServeMux()
		mux.Handle("POST /api/library/v1/media/tracker-search-options", trackersHandler)
		mux.Handle("POST /api/library/v1/media/tracker-search", trackersHandler)
		mux.Handle("POST /api/library/v1/media/tracker-release-mediainfo", trackersHandler)
		mux.Handle("GET /api/library/v1/media/cross-seed-sources", s.trackerSearch.CrossSeedSourcesHandler())
		destinations := library.TrackerDownloadRoots{Movies: cfg.MoviesTorrentPath, TVShows: cfg.TVShowsTorrentPath}
		if sample {
			destinations.RecoveryContext, destinations.ResumePending = ctx, cfg.ResumeAddJobs
		}
		adds := s.trackerSearch.AddHandler(client, destinations)
		for _, route := range []string{
			"POST /api/library/v1/media/adds", "POST /api/library/v1/media/add-previews", "POST /api/library/v1/media/manual-add-preview",
			"GET /api/library/v1/media/add-jobs",
			"GET /api/library/v1/media/add-jobs/{id}", "POST /api/library/v1/media/add-jobs/{id}/{action}",
		} {
			mux.Handle(route, adds)
		}
		mux.Handle("/", catalog)
		s.options.Library = mux
	}
	if sample && (cfg.YouTubeEnabled || cfg.PatreonEnabled) {
		s.openMediaDownloads(cfg, metadata)
	}
	s.options.Search = search.New(sources).Handler()
	return s, nil
}

func (s *nativeServices) openMediaDownloads(cfg config.Config, metadata *providers.Service) {
	queueOwner, err := youtube.Open(cfg.YouTubeDatabase, youtube.Options{
		QueueOnly: !cfg.YouTubeEnabled, Binary: cfg.YouTubeYTDLPPath, MediaRoot: cfg.YouTubeMediaDir,
		TVDB: metadata, DownloadConcurrency: cfg.YouTubeDownloadConcurrency,
	})
	if err != nil {
		slog.Error("Could not open media download storage", "error", err)
		unavailable := mediaServiceUnavailable("Media download storage is unavailable. Check the QWB server logs.")
		s.options.Downloads = unavailable
		if cfg.YouTubeEnabled {
			s.options.YouTube = unavailable
		}
		if cfg.PatreonEnabled {
			s.options.Patreon = unavailable
		}
		return
	}
	s.youtube = queueOwner
	queue := queueOwner.DownloadQueue()
	adapters := make(map[string]downloadqueue.Provider)
	if cfg.YouTubeEnabled {
		s.options.YouTube = queueOwner.Handler()
		adapters["youtube"] = queueOwner.DownloadProvider()
	}
	if cfg.PatreonEnabled {
		service, err := patreon.Open(cfg.PatreonDatabase, queue, patreon.Options{
			Binary: cfg.PatreonYTDLPPath, CookieFile: cfg.PatreonCookiesFile, MediaRoot: cfg.PatreonMediaDir,
			DownloadConcurrency: cfg.PatreonDownloadConcurrency,
		})
		if err != nil {
			slog.Error("Could not open Patreon storage", "error", err)
			s.options.Patreon = mediaServiceUnavailable("Patreon storage is unavailable. Check the QWB server logs.")
		} else {
			s.patreon, s.options.Patreon = service, service.Handler()
			adapters["patreon"] = downloadqueue.Provider{Available: service.Available, Retry: service.Retry}
		}
	}
	s.options.Downloads = queue.Handler(adapters)
}

func mediaServiceUnavailable(message string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusServiceUnavailable)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": message})
	})
}

func (s *nativeServices) close() {
	if s.cancelSearchWarmup != nil {
		s.cancelSearchWarmup()
	}
	if s.trackerSearch != nil {
		s.trackerSearch.Close()
	}
	if s.patreon != nil {
		if err := s.patreon.Close(); err != nil {
			slog.Error("Could not close Patreon storage", "error", err)
		}
	}
	if s.youtube != nil {
		if err := s.youtube.Close(); err != nil {
			slog.Error("Could not close YouTube storage", "error", err)
		}
	}
	if s.live != nil {
		s.live.Close()
	}
	if s.monitor != nil {
		if err := s.monitor.Close(); err != nil {
			slog.Error("Could not close Monitoring storage", "error", err)
		}
	}
	if s.library != nil {
		if err := s.library.Close(); err != nil {
			slog.Error("Could not close the library inventory", "error", err)
		}
	}
}

func monitorPolls(service *monitoring.Service) func(qbittorrent.MainData, time.Time, error) {
	failed := false
	return func(data qbittorrent.MainData, at time.Time, pollError error) {
		var err error
		if pollError != nil {
			err = service.MarkDisconnected("")
		} else {
			err = service.Observe(data, at)
		}
		if err != nil && !failed {
			slog.Error("Could not record a Monitoring sample", "error", err)
		}
		failed = err != nil
	}
}

type mcpOwnerKey struct{}

func trackerOwner(r *http.Request) string {
	if owner, ok := r.Context().Value(mcpOwnerKey{}).(string); ok {
		return owner
	}
	if user, ok := web.SessionUser(r.Context()); ok {
		return "web:" + user.ID
	}
	return ""
}

func mcpLibrary(handler http.Handler, owner string) http.Handler {
	if handler == nil {
		return nil
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), mcpOwnerKey{}, owner)))
	})
}
