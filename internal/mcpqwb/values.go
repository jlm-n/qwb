package mcpqwb

import (
	"cmp"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
	"golang.org/x/text/unicode/norm"
)

type row = map[string]any

func asText(value any) string {
	switch v := value.(type) {
	case nil:
		return ""
	case string:
		return v
	default:
		return fmt.Sprint(v)
	}
}

func textOr(value any, fallback string) string {
	if s := asText(value); s != "" {
		return s
	}
	return fallback
}

func number(value any) (float64, bool) {
	switch v := value.(type) {
	case json.Number:
		n, err := v.Float64()
		return n, err == nil
	case float64:
		return v, true
	case int:
		return float64(v), true
	case int64:
		return float64(v), true
	}
	return 0, false
}

func asInt64(value any) int64 {
	if v, ok := value.(json.Number); ok {
		n, _ := v.Int64()
		return n
	}
	if v, ok := value.(int64); ok {
		return v
	}
	n, _ := number(value)
	return int64(n)
}

func asInt(value any) int { return int(asInt64(value)) }

func object(value any) row {
	result, _ := value.(row)
	return result
}

func rows(value any) []row {
	items, _ := value.([]any)
	result := make([]row, 0, len(items))
	for _, item := range items {
		if record := object(item); record != nil {
			result = append(result, record)
		}
	}
	return result
}

func texts(value any) []string {
	if values, ok := value.([]string); ok {
		return values
	}
	items, _ := value.([]any)
	result := make([]string, 0, len(items))
	for _, item := range items {
		if s, ok := item.(string); ok {
			result = append(result, s)
		}
	}
	return result
}

func fields(value row, keys ...string) row {
	result := make(row, len(keys))
	for _, key := range keys {
		if v, ok := value[key]; ok {
			result[key] = v
		}
	}
	return result
}

func pageLimit(in row) int {
	if limit := asInt(in["limit"]); limit >= 1 && limit <= 200 {
		return limit
	}
	return 50
}

func pageInfo(total int, in row) row {
	offset, limit := max(0, asInt(in["offset"])), pageLimit(in)
	result := row{"total": total, "offset": offset, "limit": limit, "nextOffset": nil}
	if offset < total && limit < total-offset {
		result["nextOffset"] = offset + limit
	}
	return result
}

func paged(data row, key string, matches []row, in row) row {
	result := pageInfo(len(matches), in)
	offset := min(len(matches), asInt(result["offset"]))
	end := offset + min(len(matches)-offset, asInt(result["limit"]))
	page := matches[offset:end]
	if page == nil {
		page = []row{}
	}
	maps.Copy(result, data)
	result[key] = page
	return result
}

func sameFields(item, in row, keys ...string) bool {
	for _, key := range keys {
		if value, ok := in[key]; ok && value != nil && asText(item[key]) != asText(value) {
			return false
		}
	}
	return true
}

func contains(value string, query any) bool {
	return strings.Contains(strings.ToLower(norm.NFC.String(value)), strings.ToLower(norm.NFC.String(strings.TrimSpace(asText(query)))))
}

func sortRows(items []row, key string, descending bool, ties ...string) {
	collator := collate.New(language.Und, collate.IgnoreCase, collate.Numeric)
	slices.SortStableFunc(items, func(a, b row) int {
		order := compare(a[key], b[key], collator)
		if order != 0 {
			if descending && a[key] != nil && b[key] != nil {
				order = -order
			}
			return order
		}
		for _, tie := range ties {
			if order := compare(a[tie], b[tie], collator); order != 0 {
				return order
			}
		}
		return 0
	})
}

func compare(a, b any, collator *collate.Collator) int {
	switch {
	case a == nil && b == nil:
		return 0
	case a == nil:
		return 1
	case b == nil:
		return -1
	}
	if x, ok := number(a); ok {
		if y, ok := number(b); ok {
			return cmp.Compare(x, y)
		}
	}
	return collator.CompareString(asText(a), asText(b))
}

func finite(value any) any {
	if n, ok := number(value); ok && n >= 0 {
		return value
	}
	return nil
}

func count(value any) float64 {
	n, _ := number(value)
	return n
}

func numericString(value any) float64 {
	if n, ok := number(value); ok {
		return n
	}
	n, _ := strconv.ParseFloat(asText(value), 64)
	return n
}
