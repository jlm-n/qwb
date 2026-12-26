package library

import (
	"slices"
	"testing"
)

func TestEpisodeNumbersInRangesAndAnimeReleases(t *testing.T) {
	for _, test := range []struct {
		file string
		want []coordinate
	}{
		{"Example/Season.02/Example.S02E01-02.1080p.mkv", []coordinate{{2, 1}, {2, 2}}},
		{"Example/Season.01/Example.S01E01-1080p.mkv", []coordinate{{1, 1}}},
		{"Example/Season.03/[Release] Example - 04 (BD 1080p AAC) [1234ABCD].mkv", []coordinate{{3, 4}}},
		{"Example/Season.01/[Release]_Example_05_[Blu-Ray][1080p][Hi10][1234ABCD].mkv", []coordinate{{1, 5}}},
	} {
		if got := uniqueCoordinates(episodeCoordinates(test.file)); !slices.Equal(got, test.want) {
			t.Errorf("%s matched %v, want %v", test.file, got, test.want)
		}
	}
}

func TestScopedEpisodeCanUseAConfirmedLabelOrAnObservedShowName(t *testing.T) {
	group := &mediaGroup{kind: "show", title: "Main Name", folders: []string{"Main.Name.2023", "Alternate.Name.2023"},
		match: mediaMatch{Metadata: &candidate{ID: 1, Title: "Main Name", Year: intPointer(2023)},
			Episodes: []providerEpisode{{ID: 2, Season: 1, Number: 1, Title: "The Confirmed Episode"}}}}
	data := catalog{groups: map[string]*mediaGroup{"tvdb_1": group}}
	accept := data.episodeTitleMatcher(group)
	cases := map[string]bool{
		"Alternate.Name.2023/Season.01/Alternate.Name.S01E01.1080p.mkv":              true,
		"Main.Name.2023/Season.01/Conflicting.Name.S01E01.The.Confirmed.Episode.mkv": true,
		"Main.Name.2023/Season.01/Conflicting.Name.S01E01.Another.Episode.mkv":       false,
	}
	for file, want := range cases {
		if result := accept(file, []coordinate{{1, 1}}); result != want {
			t.Errorf("title evidence for %s = %v, want %v", file, result, want)
		}
	}
}
