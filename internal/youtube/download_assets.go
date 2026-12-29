package youtube

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"os/exec"
	"path"
	"strings"
	"time"
)

const maxEpisodeThumbnailBytes = 8 << 20

type episodeNFO struct {
	XMLName xml.Name `xml:"episodedetails"`
	Title   string   `xml:"title"`
	Season  int      `xml:"season"`
	Episode int      `xml:"episode"`
	Aired   string   `xml:"aired"`
}

func publishEpisodeAssets(season *os.Root, file publishedVideo, thumbnail []byte) {
	name := path.Base(file.Path)
	stem := strings.TrimSuffix(name, path.Ext(name))
	if len(thumbnail) != 0 {
		logEpisodeAssetError(file.Path, stem+".jpg", writeEpisodeAsset(season, stem+".jpg", thumbnail))
	}

	day, err := time.Parse(time.DateOnly, file.airDate)
	if err != nil || day.Year() != file.seasonYear || file.episodeIndex < 0 || file.episodeIndex > maxDailyEpisodeIndex {
		return
	}
	// The filename contains the year twice. Skip the second occurrence so Plex
	// gets a stable episode number that fits in a signed 32-bit integer.
	episode := (int(day.Month())*100+day.Day())*(maxDailyEpisodeIndex+1) + file.episodeIndex
	pattern := fmt.Sprintf("Pattern: *.S{s,l4}E%d{e,l10}.*.mkv\nPattern: *.S{s,l4}E%d{e,l10}.*.mp4\n", day.Year(), day.Year())
	logEpisodeAssetError(file.Path, ".plexmatch", writeEpisodeAsset(season, ".plexmatch", []byte(pattern)))
	if file.title == "" || file.title == file.videoID {
		return
	}
	doc, err := xml.MarshalIndent(episodeNFO{
		Title: file.title, Season: file.seasonYear, Episode: episode, Aired: file.airDate,
	}, "", "  ")
	if err != nil {
		logEpisodeAssetError(file.Path, stem+".nfo", err)
		return
	}
	contents := append(append([]byte(xml.Header), doc...), '\n')
	logEpisodeAssetError(file.Path, stem+".nfo", writeEpisodeAsset(season, stem+".nfo", contents))
}

func loadEpisodeThumbnail(ctx context.Context, workspace *os.Root, workdir string) ([]byte, error) {
	for _, ext := range []string{".jpg", ".jpeg", ".png", ".webp", ".avif"} {
		data, err := readEpisodeThumbnail(workspace, "video"+ext)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if _, err := jpeg.DecodeConfig(bytes.NewReader(data)); err == nil {
			return data, nil
		}
		return convertEpisodeThumbnail(ctx, workdir, data)
	}
	return nil, nil
}

func convertEpisodeThumbnail(ctx context.Context, workdir string, data []byte) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-loglevel", "error", "-protocol_whitelist", "pipe",
		"-i", "pipe:0", "-frames:v", "1", "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1")
	configureDownloadWorkspace(cmd, workdir)
	cmd.Stdin = bytes.NewReader(data)
	output := limitedBuffer{limit: maxEpisodeThumbnailBytes}
	cmd.Stdout = &output
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("convert image to JPEG: %w", err)
	}
	if output.capped {
		return nil, errors.New("episode thumbnail exceeds the size limit")
	}
	if _, err := jpeg.DecodeConfig(bytes.NewReader(output.buffer.Bytes())); err != nil {
		return nil, err
	}
	return output.buffer.Bytes(), nil
}

func readEpisodeThumbnail(workspace *os.Root, filename string) ([]byte, error) {
	info, err := workspace.Lstat(filename)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxEpisodeThumbnailBytes {
		return nil, errors.New("invalid episode thumbnail file")
	}
	file, err := workspace.Open(filename)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	current, err := file.Stat()
	if err != nil || !os.SameFile(info, current) {
		return nil, errors.New("invalid episode thumbnail file")
	}
	data, err := io.ReadAll(io.LimitReader(file, maxEpisodeThumbnailBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxEpisodeThumbnailBytes {
		return nil, errors.New("episode thumbnail exceeds the size limit")
	}
	return data, nil
}

func writeEpisodeAsset(season *os.Root, name string, contents []byte) error {
	if _, err := season.Lstat(name); err == nil {
		return nil // Preserve local artwork, metadata and scanner hints supplied by the user.
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	file, pending, err := createDownloadStage(season)
	if err != nil {
		return err
	}
	defer season.Remove(pending)
	_, writeErr := file.Write(contents)
	if err := errors.Join(writeErr, file.Sync(), file.Close()); err != nil {
		return err
	}
	if err := season.Link(pending, name); !errors.Is(err, fs.ErrExist) {
		return err
	}
	return nil
}

func logEpisodeAssetError(video, asset string, err error) {
	if err != nil {
		slog.Warn("Could not publish YouTube episode asset", "video", video, "asset", asset, "error", err)
	}
}
