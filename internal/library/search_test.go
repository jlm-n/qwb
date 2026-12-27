package library

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/jlm-n/qwb/internal/search"
)

func TestGlobalSearchKeepsPreferredFolderAndEpisodeRoutesAfterDatabaseChanges(t *testing.T) {
	ctx := context.Background()
	filename := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, filename)
	writer, err := sql.Open("sqlite", filename)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Close()

	const folder = "Local.Show.2023/Season 1/Alternate Folder"
	const match = `{"metadata":{"id":16,"title":"Recipient"},"episodes":[{"id":44,"season":1,"number":7,"title":"Correct Title"}]}`
	if _, err := writer.Exec("INSERT INTO inventory_files VALUES('tvshows','rev2',?,10,'2025-01-02','stub','unassociated','[]',0,0)", folder+"/Recipient.S01E07.Correct.Title.mkv"); err != nil {
		t.Fatal(err)
	}
	if _, err := writer.Exec("INSERT INTO media_matches VALUES(?,?)", observationKey("show", "", "Recipient", nil), match); err != nil {
		t.Fatal(err)
	}
	if _, err := writer.Exec("INSERT INTO media_identities VALUES('tvdb_16',?,?)", match, folder); err != nil {
		t.Fatal(err)
	}
	service, err := Open(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	if _, err := service.SearchEntries(ctx); err != nil {
		t.Fatal(err)
	}
	searcher := search.New(search.Sources{Library: service.SearchEntries})

	response, err := searcher.Search(ctx, "Alternate Folder S01E07")
	if err != nil || len(response.Groups) != 1 || response.Groups[0].Results[0]["episodeId"] != int64(44) ||
		response.Groups[0].Results[0]["showKey"] != "tvdb_16" {
		t.Fatalf("Preferred folder did not resolve to the matched episode: %+v, %v", response, err)
	}

	if _, err := writer.Exec("DELETE FROM inventory_files WHERE path=?", folder+"/Recipient.S01E07.Correct.Title.mkv"); err != nil {
		t.Fatal(err)
	}
	response, err = searcher.Search(ctx, "Alternate Folder S01E07")
	if err != nil || len(response.Groups) != 0 {
		t.Fatalf("Search retained the removed path: %+v, %v", response, err)
	}
	response, err = searcher.Search(ctx, "Recipient S01E07")
	if err != nil || len(response.Groups) != 1 || response.Groups[0].Results[0]["episodeId"] != int64(44) {
		t.Fatalf("Cached metadata episode was lost when removing its local file: %+v, %v", response, err)
	}
}
