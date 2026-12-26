package compat

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const workerHeader = "X-QWB-Worker-Token"

// Worker runs the existing media services behind a private local socket.
type Worker struct {
	http.Handler
	transport *http.Transport
	cancel    context.CancelFunc
	exited    chan struct{}
	directory string
}

func Start(ctx context.Context, script, origin, configPath string) (*Worker, error) {
	dir, err := os.MkdirTemp("", "qwb-w-")
	if err != nil {
		return nil, fmt.Errorf("create QWB worker directory: %w", err)
	}
	processContext, cancel := context.WithCancel(context.Background())
	socket := filepath.Join(dir, "s")
	var randomToken [32]byte
	_, _ = rand.Read(randomToken[:])
	token := hex.EncodeToString(randomToken[:])

	cmd := exec.CommandContext(processContext, "node", script, "--go-worker")
	cmd.Env = append(os.Environ(),
		"QWB_GO_WORKER_SOCKET="+socket,
		"QWB_GO_WORKER_TOKEN="+token,
		"QWB_CONFIG_PATH="+configPath,
		"QWB_ORIGIN="+origin,
	)
	cmd.Stdout = os.Stderr
	cmd.Stderr = os.Stderr
	cmd.WaitDelay = 5 * time.Second
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	if err := cmd.Start(); err != nil {
		cancel()
		_ = os.RemoveAll(dir)
		return nil, fmt.Errorf("start QWB media worker: %w", err)
	}

	dialer := net.Dialer{Timeout: 2 * time.Second}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return dialer.DialContext(ctx, "unix", socket)
		},
		IdleConnTimeout:       30 * time.Second,
		ResponseHeaderTimeout: 2 * time.Minute,
	}
	worker := &Worker{
		Handler:   proxy(transport, token),
		transport: transport,
		cancel:    cancel,
		exited:    make(chan struct{}),
		directory: dir,
	}
	go func() {
		_ = cmd.Wait()
		close(worker.exited)
	}()
	if err := worker.waitReady(ctx, token); err != nil {
		worker.Close()
		return nil, err
	}
	return worker, nil
}

func proxy(transport http.RoundTripper, token string) http.Handler {
	proxy := &httputil.ReverseProxy{
		Transport: transport,
		Rewrite: func(req *httputil.ProxyRequest) {
			req.Out.URL.Scheme = "http"
			req.Out.URL.Host = "qwb-worker"
			req.Out.Host = "qwb-worker"
			req.Out.Header.Set(workerHeader, token)
			req.Out.Header.Del("X-QWB-Mcp-Internal")
			req.Out.Header.Del("Cookie")
			req.Out.Header.Del("Proxy-Authorization")
			if req.Out.URL.Path != "/mcp" {
				req.Out.Header.Del("Authorization")
			}
		},
		ModifyResponse: func(response *http.Response) error {
			response.Header.Del("Set-Cookie")
			response.Header.Del(workerHeader)
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			http.Error(w, "The QWB media worker is unavailable.", http.StatusBadGateway)
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		canonical := strings.TrimSuffix(r.URL.Path, "/")
		if r.URL.RawPath != "" || strings.Contains(canonical, "\\") || path.Clean(canonical) != canonical {
			http.Error(w, "Unexpected QWB media path.", http.StatusBadRequest)
			return
		}
		proxy.ServeHTTP(w, r)
	})
}

func (worker *Worker) waitReady(ctx context.Context, token string) error {
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	client := &http.Client{Transport: worker.transport, Timeout: time.Second}
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()

	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://qwb-worker/healthz", nil)
		if err != nil {
			return err
		}
		req.Header.Set(workerHeader, token)
		if response, err := client.Do(req); err == nil {
			_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 1024))
			_ = response.Body.Close()
			if response.StatusCode == http.StatusOK {
				return nil
			}
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("wait for QWB media worker: %w", ctx.Err())
		case <-worker.exited:
			return errors.New("QWB media worker exited during startup")
		case <-ticker.C:
		}
	}
}

func (worker *Worker) Close() {
	worker.transport.CloseIdleConnections()
	worker.cancel()
	<-worker.exited
	_ = os.RemoveAll(worker.directory)
}

func (worker *Worker) Done() <-chan struct{} {
	return worker.exited
}
