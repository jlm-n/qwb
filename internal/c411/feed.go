package c411

import (
	"bytes"
	"encoding/xml"
	"errors"
	"io"
	"strings"
)

var invalidFeed = errors.New("C411 returned an invalid Torznab result list.")

type rawItem struct {
	title, details, download, size, seeders, completed, hash, tmdb, imdb, category string
}

type rawFeed struct {
	items         []rawItem
	total, offset *int64
}

type feedParser struct {
	feed        rawFeed
	depth       int
	hasRoot     bool
	hasChannel  bool
	inChannel   bool
	currentItem *rawItem
	field       *string
	value       strings.Builder
}

func parseFeed(body []byte) (rawFeed, error) {
	decoder := xml.NewDecoder(bytes.NewReader(body))
	parser := feedParser{}
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return rawFeed{}, invalidFeed
		}
		switch token := token.(type) {
		case xml.Directive:
			return rawFeed{}, invalidFeed
		case xml.StartElement:
			if !parser.open(token) {
				return rawFeed{}, invalidFeed
			}
		case xml.EndElement:
			parser.close()
		case xml.CharData:
			if parser.field != nil {
				parser.value.Write(token)
			}
			if parser.depth == 0 && len(bytes.TrimSpace(token)) != 0 {
				return rawFeed{}, invalidFeed
			}
		}
	}
	if parser.depth != 0 || !parser.hasRoot || !parser.hasChannel {
		return rawFeed{}, invalidFeed
	}
	return parser.feed, nil
}

func (p *feedParser) open(tag xml.StartElement) bool {
	p.depth++
	local := tag.Name.Local
	switch p.depth {
	case 1:
		if p.hasRoot || local != "rss" {
			return false
		}
		p.hasRoot = true
	case 2:
		if local == "error" {
			return false
		}
		p.inChannel = local == "channel"
		p.hasChannel = p.hasChannel || p.inChannel
	case 3:
		if p.inChannel {
			switch local {
			case "error":
				return false
			case "item":
				p.currentItem = &rawItem{}
			case "response":
				p.feed.total = number(attribute(tag, "total"))
				p.feed.offset = number(attribute(tag, "offset"))
			}
		}
	case 4:
		if p.currentItem != nil {
			p.field = p.currentItem.field(local)
			p.currentItem.readAttribute(tag)
		}
	}
	return true
}

func (p *feedParser) close() {
	if p.depth == 4 && p.field != nil {
		if value := strings.TrimSpace(p.value.String()); value != "" {
			*p.field = value
		}
		p.field = nil
		p.value.Reset()
	} else if p.depth == 3 && p.currentItem != nil {
		p.feed.items = append(p.feed.items, *p.currentItem)
		p.currentItem = nil
	}
	p.depth--
}

func attribute(tag xml.StartElement, name string) string {
	for _, attr := range tag.Attr {
		if attr.Name.Space == "" && attr.Name.Local == name {
			return strings.TrimSpace(attr.Value)
		}
	}
	return ""
}

func (i *rawItem) field(name string) *string {
	switch name {
	case "title":
		return &i.title
	case "link":
		return &i.details
	case "size":
		return &i.size
	default:
		return nil
	}
}

func (i *rawItem) readAttribute(tag xml.StartElement) {
	switch tag.Name.Local {
	case "enclosure":
		i.download = attribute(tag, "url")
		if i.size == "" {
			i.size = attribute(tag, "length")
		}
	case "attr":
		field := i.torznabField(attribute(tag, "name"))
		if field != nil && *field == "" {
			*field = attribute(tag, "value")
		}
	}
}

func (i *rawItem) torznabField(name string) *string {
	switch name {
	case "seeders":
		return &i.seeders
	case "grabs":
		return &i.completed
	case "infohash":
		return &i.hash
	case "tmdbid":
		return &i.tmdb
	case "imdbid":
		return &i.imdb
	case "category":
		return &i.category
	case "size":
		return &i.size
	default:
		return nil
	}
}
