package library

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"

	"github.com/jlm-n/qwb/internal/qbittorrent"
)

func randomGeneration() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

func (s *Service) reconcileInventory(all []rootInventory, changed map[string]bool, inventory *qbittorrent.Inventory) {
	if inventory == nil {
		return
	}
	s.changeProgress(func(p *inventoryProgress) {
		p.Phase, p.TorrentFilesTotal = "matching", len(inventory.Members)
	})
	byPath := make(map[string]*indexedFile)
	byIdentity := make(map[string][]*indexedFile)
	found := make(map[*indexedFile][]TorrentLink)
	for _, root := range all {
		base := s.analysisMapping(root.ID).LocalPath
		if base == "" || root.Configuration != s.rootConfig(root.ID) {
			continue
		}
		for i := range root.Files {
			file := &root.Files[i]
			if !validFolder(file.Path) || file.Path == "" {
				continue
			}
			byPath[filepath.Join(base, filepath.FromSlash(file.Path))] = file
			if file.Identity != "" && !file.Stale && !root.Stale {
				byIdentity[file.Identity] = append(byIdentity[file.Identity], file)
			}
		}
	}
	complete := inventory.Complete
	for i, member := range inventory.Members {
		mapping, relative := s.torrentMapping(member.Path)
		if mapping.LocalPath != "" && relative != "" {
			full := filepath.Join(mapping.LocalPath, filepath.FromSlash(relative))
			matches := make(map[*indexedFile]string)
			direct := func(name string, incomplete bool) bool {
				if file := byPath[name]; file != nil {
					if !memberSizeMatches(member, file.Size, incomplete) {
						file.mismatch = true
						return false
					}
					matches[file] = "path"
					if !file.Stale {
						addIdentityMatches(matches, byIdentity[file.Identity], file.Size, file.ModifiedAt)
					}
					return true
				}
				if len(byIdentity) == 0 {
					return false
				}
				// For hardlinked imports the client may keep its own path outside
				// both library roots. Verify only the exact mapped member.
				real, err := filepath.EvalSymlinks(name)
				if os.IsNotExist(err) {
					if _, rootErr := os.Stat(mapping.LocalPath); rootErr != nil {
						complete = false
					}
					return false
				}
				if err != nil {
					complete = false
					return false
				}
				base, err := filepath.EvalSymlinks(mapping.LocalPath)
				if err != nil || real != filepath.Join(base, filepath.FromSlash(relative)+strings.TrimPrefix(name, full)) {
					complete = false
					return false
				}
				info, err := os.Lstat(real)
				if err != nil || !info.Mode().IsRegular() {
					complete = false
					return false
				}
				identity, hardlinked := volumeID(info)
				if hardlinked && memberSizeMatches(member, info.Size(), incomplete) {
					addIdentityMatches(matches, byIdentity[identity], info.Size(), isoStat(info))
				}
				return memberSizeMatches(member, info.Size(), incomplete)
			}
			current := direct(full, false)
			partialName := full + ".!qB"
			partial := (member.Progress < 1 || (!current && byPath[partialName] != nil)) && direct(partialName, true)
			for file, evidence := range matches {
				if current && partial {
					file.mismatch = true
					continue
				}
				found[file] = append(found[file], TorrentLink{
					Hash: member.Hash, Name: member.TorrentName, Tracker: member.Tracker,
					Index: member.Index, Progress: member.Progress, Priority: member.Priority, Evidence: evidence,
				})
			}
		}
		if i%64 == 63 || i+1 == len(inventory.Members) {
			s.changeProgress(func(p *inventoryProgress) { p.TorrentFilesChecked = i + 1 })
		}
	}
	for _, root := range all {
		if !changed[root.ID] {
			continue
		}
		for i := range root.Files {
			file := &root.Files[i]
			if linked := found[file]; len(linked) > 0 {
				file.Association, file.Torrents, file.Incomplete = "linked", linked, true
				for _, link := range linked {
					if link.Progress >= 1 {
						file.Incomplete = false
						break
					}
				}
				continue
			}
			if complete && !root.Stale && !file.Stale && !file.mismatch {
				if file.Incomplete {
					file.Association = "unknown"
				} else {
					file.Association = "unassociated"
				}
				file.Torrents = []TorrentLink{}
			} else if file.mismatch || len(file.Torrents) == 0 {
				file.Association, file.Torrents = "unknown", []TorrentLink{}
			}
		}
	}
}

func memberSizeMatches(member qbittorrent.InventoryMember, size int64, partial bool) bool {
	return size == member.Size || member.Progress < 1 && (member.Progress > 0 || partial) && size < member.Size
}

func addIdentityMatches(matches map[*indexedFile]string, files []*indexedFile, size int64, modified string) {
	for _, file := range files {
		if _, exists := matches[file]; !exists && file.Size == size && file.ModifiedAt == modified {
			matches[file] = "hardlink"
		}
	}
}
