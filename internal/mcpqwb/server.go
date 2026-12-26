// Package mcpqwb exposes the QWB tool contract on the native Go services.
package mcpqwb

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// tools.json records the input schemas, descriptions, and annotations of the
// existing QWB tools. The Go handlers below implement their operations.
//
//go:embed tools.json
var toolDefinitions []byte

type API struct {
	Library  http.Handler
	Torrents http.Handler
}

func Server(api API, version string) (*mcp.Server, error) {
	var definitions []struct {
		Name, Description string
		InputSchema       json.RawMessage
		Annotations       *mcp.ToolAnnotations
	}
	if err := json.Unmarshal(toolDefinitions, &definitions); err != nil {
		return nil, fmt.Errorf("read QWB MCP schemas: %w", err)
	}
	s := mcp.NewServer(&mcp.Implementation{Name: "qwb", Version: version}, &mcp.ServerOptions{
		Instructions: "QWB manages qBittorrent torrents and a local media library. Check inventory freshness and use the exact identifiers returned by the tools for subsequent actions.",
	})
	for _, def := range definitions {
		mcp.AddTool(s, &mcp.Tool{Name: def.Name, Description: def.Description, InputSchema: def.InputSchema, Annotations: def.Annotations},
			func(ctx context.Context, _ *mcp.CallToolRequest, input map[string]any) (*mcp.CallToolResult, any, error) {
				data, err := api.call(ctx, def.Name, input)
				if err != nil {
					return nil, nil, err
				}
				if object, ok := data.(map[string]any); ok {
					return nil, object, nil
				}
				return nil, map[string]any{"result": data}, nil
			})
	}
	return s, nil
}

func HTTP(server *mcp.Server, token, origin string) http.Handler {
	expected := sha256.Sum256([]byte(token))
	canonical, err := url.Parse(origin)
	if err != nil || canonical.Host == "" {
		return http.NotFoundHandler()
	}
	transport := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server },
		&mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true, MaxRequestBodyBytes: 1 << 20, DisableLocalhostProtection: true})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		origins := r.Header.Values("Origin")
		if !strings.EqualFold(r.Host, canonical.Host) || len(origins) > 1 || (len(origins) == 1 && origins[0] != origin) {
			http.Error(w, "Origin is not allowed.", http.StatusForbidden)
			return
		}
		authorization := r.Header.Values("Authorization")
		var supplied string
		if len(authorization) == 1 {
			fields := strings.Fields(authorization[0])
			if len(fields) == 2 && strings.EqualFold(fields[0], "Bearer") {
				supplied = fields[1]
			}
		}
		digest := sha256.Sum256([]byte(supplied))
		if token == "" || supplied == "" || subtle.ConstantTimeCompare(digest[:], expected[:]) != 1 {
			w.Header().Set("WWW-Authenticate", `Bearer realm="qwb-mcp"`)
			http.Error(w, "A valid bearer token is required.", http.StatusUnauthorized)
			return
		}
		transport.ServeHTTP(w, r)
	})
}

func (api API) call(ctx context.Context, name string, input map[string]any) (any, error) {
	if torrentTools[name] {
		return api.torrentTool(ctx, name, input)
	}
	return api.libraryTool(ctx, name, input)
}

func callAPI(ctx context.Context, handler http.Handler, method, path string, fields url.Values, body any) (any, error) {
	if handler == nil {
		return nil, errors.New("The requested QWB API is unavailable.")
	}
	var payload []byte
	var contentType string
	if form, ok := body.(url.Values); ok {
		payload = []byte(form.Encode())
		contentType = "application/x-www-form-urlencoded"
	} else if body != nil {
		var err error
		payload, err = json.Marshal(body)
		if err != nil {
			return nil, err
		}
		contentType = "application/json"
	}
	target := &url.URL{Path: path, RawQuery: fields.Encode()}
	r := httptest.NewRequestWithContext(ctx, method, target.RequestURI(), bytes.NewReader(payload))
	if contentType != "" {
		r.Header.Set("Content-Type", contentType)
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	result := w.Result()
	defer result.Body.Close()
	if result.StatusCode < 200 || result.StatusCode >= 300 {
		var failure struct {
			Error string
		}
		_ = json.Unmarshal(w.Body.Bytes(), &failure)
		if failure.Error != "" && strings.HasPrefix(path, libraryPrefix) {
			return nil, fmt.Errorf("QWB API returned HTTP %d. %s", result.StatusCode, failure.Error)
		}
		return nil, fmt.Errorf("QWB API returned HTTP %d.", result.StatusCode)
	}
	if w.Body.Len() == 0 {
		return nil, nil
	}
	var value any
	decoder := json.NewDecoder(bytes.NewReader(w.Body.Bytes()))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil {
		if strings.Contains(result.Header.Get("Content-Type"), "application/json") {
			return nil, errors.New("QWB returned invalid JSON.")
		}
		return w.Body.String(), nil
	}
	return value, nil
}
