package library

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTitleDeletionPreviewWithoutBodyReviewsFilesOnly(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/delete-preview", nil)
	files, torrents, err := titleDeletionOptions(request)
	if err != nil || !files || torrents {
		t.Fatalf("Unexpected default deletion scope: files=%v torrents=%v error=%v", files, torrents, err)
	}
	request = httptest.NewRequest(http.MethodPost, "/delete-preview", strings.NewReader(`{"deleteFiles":false,"removeTorrents":true}`))
	files, torrents, err = titleDeletionOptions(request)
	if err != nil || files || !torrents {
		t.Fatalf("Unexpected explicit deletion scope: files=%v torrents=%v error=%v", files, torrents, err)
	}
}
