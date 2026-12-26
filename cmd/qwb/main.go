package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jlm-n/qwb"
	"github.com/jlm-n/qwb/internal/auth"
	"github.com/jlm-n/qwb/internal/compat"
	"github.com/jlm-n/qwb/internal/config"
	"github.com/jlm-n/qwb/internal/mcpqwb"
	"github.com/jlm-n/qwb/internal/qbittorrent"
	"github.com/jlm-n/qwb/internal/web"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Stdout); err != nil {
		slog.Error("QWB Go failed", "error", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string, output io.Writer) error {
	recovery := len(args) == 2 && args[0] == "recover"
	command := len(args) == 1 && (args[0] == "snapshot" || args[0] == "sync" || args[0] == "bootstrap" || args[0] == "mcp" || args[0] == "health")
	if len(args) != 0 && !recovery && !command {
		return errors.New("usage: qwb [snapshot|sync|mcp|health|bootstrap|recover USERNAME]")
	}
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	if len(args) == 0 {
		return serve(ctx, cfg)
	}
	if recovery {
		return enrollmentLink(cfg, args[1], true, output)
	}
	if args[0] == "health" {
		return checkHealth(ctx, cfg, output)
	}
	if args[0] == "mcp" {
		return serveMCP(ctx, cfg, output)
	}
	if args[0] == "bootstrap" {
		if cfg.AdminUsername == "" {
			return errors.New("set QWB_ADMIN_USERNAME before issuing the first invitation")
		}
		return enrollmentLink(cfg, cfg.AdminUsername, false, output)
	}

	client, err := qbittorrent.NewClientWithTimeout(cfg.QBittorrentURL, cfg.QBittorrentToken, cfg.QBittorrentTimeout)
	if err != nil {
		return err
	}
	if args[0] == "sync" {
		return printSync(ctx, client, output, cfg.PollInterval)
	}
	return printSnapshot(ctx, client, output)
}

func checkHealth(ctx context.Context, cfg config.Config, output io.Writer) error {
	host, port, err := net.SplitHostPort(cfg.ListenAddress)
	if err != nil {
		return err
	}
	switch host {
	case "0.0.0.0":
		host = "127.0.0.1"
	case "::":
		host = "::1"
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+net.JoinHostPort(host, port)+"/healthz", nil)
	if err != nil {
		return err
	}
	request.Host = cfg.Origin.Host
	client := &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("health check returned HTTP %d", response.StatusCode)
	}
	_, err = fmt.Fprintln(output, "OK")
	return err
}

func enrollmentLink(cfg config.Config, username string, recovery bool, output io.Writer) error {
	identity, err := auth.Open(cfg.AuthDatabase, cfg.Origin.String())
	if err != nil {
		return err
	}
	defer identity.Close()
	issue := identity.Bootstrap
	if recovery {
		issue = identity.Recovery
	}
	token, err := issue(username)
	if err != nil {
		return err
	}
	enroll := *cfg.Origin
	enroll.Path = "/"
	enroll.Fragment = "/enroll?" + url.Values{"token": {token}}.Encode()
	_, err = fmt.Fprintln(output, enroll.String())
	return err
}

// The snapshot command reads qBittorrent once and prints a summary.
func printSnapshot(ctx context.Context, client *qbittorrent.Client, output io.Writer) error {
	snapshot, err := client.Snapshot(ctx)
	if err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(struct {
		RID          int64 `json:"rid"`
		TorrentCount int   `json:"torrentCount"`
	}{RID: snapshot.RID, TorrentCount: len(snapshot.Torrents)})
}

// The foreground sync command keeps the qBittorrent cursor in memory.
func printSync(ctx context.Context, client *qbittorrent.Client, output io.Writer, interval time.Duration) error {
	syncer := qbittorrent.NewSyncer(client)
	encoder := json.NewEncoder(output)
	for ctx.Err() == nil {
		result, err := syncer.Poll(ctx)
		if ctx.Err() != nil {
			return nil
		}
		if err != nil {
			slog.Warn("qBittorrent sync failed. The next poll will request a full snapshot", "error", err)
		} else if err := encoder.Encode(result); err != nil {
			return err
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(interval):
		}
	}
	return nil
}

func serve(ctx context.Context, cfg config.Config) error {
	frontend, err := qwb.Frontend()
	if err != nil {
		return err
	}
	listener, err := net.Listen("tcp", cfg.ListenAddress)
	if err != nil {
		return fmt.Errorf("listen on %s: %w", cfg.ListenAddress, err)
	}
	defer listener.Close()

	var authService web.SessionSource
	if !cfg.DevDisableAuth {
		identity, err := auth.Open(cfg.AuthDatabase, cfg.Origin.String())
		if err != nil {
			return err
		}
		defer identity.Close()
		authService = identity
	}
	var options web.Options
	var workerDone <-chan struct{}
	if cfg.WorkerScript != "" {
		client, err := qbittorrent.NewClientWithTimeout(cfg.QBittorrentURL, cfg.QBittorrentToken, cfg.QBittorrentTimeout)
		if err != nil {
			return err
		}
		options.Torrents = client.Handler(ctx, cfg.PollInterval)
		worker, err := compat.Start(ctx, cfg.WorkerScript, cfg.Origin.String(), cfg.LoadedPath)
		if err != nil {
			return err
		}
		defer worker.Close()
		options.Worker = worker
		workerDone = worker.Done()
	} else {
		services, err := openNative(ctx, cfg, true)
		if err != nil {
			return err
		}
		defer services.close()
		options = services.options
		if cfg.MCPEnabled {
			mcpServer, err := mcpqwb.Server(mcpqwb.API{Library: mcpLibrary(options.Library, "mcp:http"), Torrents: options.Torrents}, version)
			if err != nil {
				return err
			}
			options.MCP = mcpqwb.HTTP(mcpServer, cfg.MCPToken, cfg.Origin.String())
		}
	}
	options.Origin, options.Auth, options.DevDisableAuth = cfg.Origin, authService, cfg.DevDisableAuth
	options.MCPEnabled, options.MCPNetworks, options.TrustedProxies = cfg.MCPEnabled, cfg.MCPNetworks, cfg.TrustedProxies
	handler, err := web.Handler(frontend, options)
	if err != nil {
		return err
	}
	if cfg.LoadedPath != "" {
		slog.Info("Loaded QWB configuration", "path", cfg.LoadedPath)
	}
	if cfg.DevDisableAuth {
		slog.Info("Authentication disabled for local development")
	}
	slog.Info("QWB Go listening", "address", listener.Addr(), "origin", cfg.Origin.String())

	server := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       60 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}
	served := make(chan error, 1)
	go func() { served <- server.Serve(listener) }()

	select {
	case err := <-served:
		return err
	case <-workerDone:
		_ = server.Close()
		return errors.New("QWB media worker exited")
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			_ = server.Close()
			return err
		}
		return nil
	}
}

var version = "dev"

func serveMCP(ctx context.Context, cfg config.Config, output io.Writer) error {
	services, err := openNative(ctx, cfg, false)
	if err != nil {
		return err
	}
	defer services.close()
	server, err := mcpqwb.Server(mcpqwb.API{Library: mcpLibrary(services.options.Library, "mcp:stdio"), Torrents: services.options.Torrents}, version)
	if err != nil {
		return err
	}
	return server.Run(ctx, &mcp.IOTransport{Reader: os.Stdin, Writer: writerCloser{output}})
}

type writerCloser struct{ io.Writer }

func (writerCloser) Close() error { return nil }
