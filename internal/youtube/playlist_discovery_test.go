package youtube

import (
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
)

func TestChannelPlaylistDiscoveryUsesMetadataOnly(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	binary := filepath.Join(t.TempDir(), "yt-dlp")
	const fixture = `#!/bin/sh
set -eu
simulate=false
skip=false
flat=false
for arg do
  case "$arg" in
    --simulate) simulate=true ;;
    --skip-download) skip=true ;;
    --flat-playlist) flat=true ;;
  esac
  last="$arg"
done
[ "$simulate" = true ] && [ "$skip" = true ] && [ "$flat" = true ] && [ "$last" = 'https://www.youtube.com/@Example/playlists' ] || exit 1
printf '%s' '{"entries":[null,{"_type":"url","title":"A playlist","url":"https://youtube.com/playlist?list=PLabc&si=test"},
  {"title":"Duplicate","url":"https://www.youtube.com/playlist?list=PLabc"},
  {"title":"A video","url":"https://www.youtube.com/watch?v=AbCdEfGhIj0"},
  {"title":"A foreign URL","url":"https://example.com/playlist?list=PLxyz"},
  {"title":"Another playlist","url":"https://www.youtube.com/playlist?list=PLxyz"}]}'
`
	if err := os.WriteFile(binary, []byte(fixture), 0700); err != nil {
		t.Fatal(err)
	}
	service := testService(t, Options{Binary: binary})
	handler := service.Handler()
	response := request[struct{ Playlists []channelPlaylist }](t, handler, http.MethodPost, "/playlists",
		map[string]string{"url": "https://youtube.com/@Example/playlists?view=1"}, http.StatusOK)
	want := []channelPlaylist{
		{URL: "https://www.youtube.com/playlist?list=PLabc", Title: "A playlist"},
		{URL: "https://www.youtube.com/playlist?list=PLxyz", Title: "Another playlist"},
	}
	if !slices.Equal(response.Playlists, want) {
		t.Fatalf("unexpected playlists: %+v", response.Playlists)
	}
	request[map[string]string](t, handler, http.MethodPost, "/playlists",
		map[string]string{"url": want[0].URL}, http.StatusBadRequest)
	sources, err := service.listSources(t.Context())
	if err != nil || len(sources) != 0 {
		t.Fatalf("playlist discovery saved sources: %+v, %v", sources, err)
	}
}
