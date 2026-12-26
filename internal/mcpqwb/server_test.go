package mcpqwb

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestPublishedToolsAndCalls(t *testing.T) {
	const hash = "54aa703c4fc823145dd0061c05e4a0f4e299b7d0"
	var torrentWrites int
	api := API{
		Torrents: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/api/v2/torrents/info":
				_, _ = w.Write([]byte(`[{"hash":"` + hash + `","name":"Sample torrent","state":"stalledUP","progress":1,"total_size":300}]`))
			case "/api/v2/torrents/delete":
				torrentWrites++
				if r.PostFormValue("hashes") != hash || r.PostFormValue("deleteFiles") != "false" {
					t.Errorf("unexpected delete form: %v", r.PostForm)
				}
			default:
				http.NotFound(w, r)
			}
		}),
		Library: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/api/library/v1/media/titles" {
				http.NotFound(w, r)
				return
			}
			_, _ = w.Write([]byte(`{"titles":[{"title":"Test Movie","key":"YWJj","localStatus":"present"}]}`))
		}),
	}
	server, err := Server(api, "test")
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	clientTransport, serverTransport := mcp.NewInMemoryTransports()
	session, err := server.Connect(ctx, serverTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	connection, err := client.Connect(ctx, clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	list, err := connection.ListTools(ctx, nil)
	if err != nil || len(list.Tools) != 46 {
		t.Fatalf("tool inventory: %v %v", list, err)
	}
	cases := []struct {
		name      string
		arguments row
		contains  string
	}{
		{"qwb_list_torrents", row{"search": "sample"}, "Sample torrent"},
		{"qwb_list_media_titles", row{"kind": "movie", "q": "/^test"}, "Test Movie"},
		{"qwb_remove_torrents", row{"hashes": []string{strings.ToUpper(hash)}}, `"deleteFiles":false`},
	}
	for _, test := range cases {
		result, err := connection.CallTool(ctx, &mcp.CallToolParams{Name: test.name, Arguments: test.arguments})
		if err != nil || result.IsError {
			contents, _ := json.Marshal(result)
			t.Fatalf("%s: %s %v", test.name, contents, err)
		}
		contents, err := json.Marshal(result.StructuredContent)
		if err != nil || !strings.Contains(string(contents), test.contains) {
			t.Errorf("%s contents: %s (%v)", test.name, contents, err)
		}
	}
	if torrentWrites != 1 {
		t.Fatalf("unexpected writes: %d", torrentWrites)
	}
}

func TestStreamableHTTPRequiresExactOriginAndToken(t *testing.T) {
	service, err := Server(API{}, "test")
	if err != nil {
		t.Fatal(err)
	}
	handler := HTTP(service, "mcp-fixture-token", "https://qwb.example.net")
	for _, tc := range []struct {
		host, origin, authorization string
		want                        int
	}{
		{"qwb.example.net", "", "", 401},
		{"qwb.example.net", "https://bad.example.net", "Bearer mcp-fixture-token", 403},
		{"bad.example.net", "", "Bearer mcp-fixture-token", 403},
		{"qwb.example.net", "https://qwb.example.net", "Bearer mcp-fixture-token", 200},
	} {
		r := httptest.NewRequest(http.MethodPost, "https://"+tc.host+"/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}`))
		r.Header.Set("Accept", "application/json, text/event-stream")
		r.Header.Set("Content-Type", "application/json")
		if tc.origin != "" {
			r.Header.Set("Origin", tc.origin)
		}
		if tc.authorization != "" {
			r.Header.Set("Authorization", tc.authorization)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Errorf("request to %s: got HTTP %d want %d, %s", tc.host, w.Code, tc.want, w.Body)
		}
	}
}
