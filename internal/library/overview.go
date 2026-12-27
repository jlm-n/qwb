package library

import "net/http"

type collectionOverview struct {
	Shows   int `json:"shows"`
	Movies  int `json:"movies"`
	Folders int `json:"folders"`
}

func (s *Service) collectionOverview(r *http.Request) (any, error) {
	ctx := r.Context()
	shows, err := s.readCatalog(ctx, "show")
	if err != nil {
		return nil, err
	}
	movies, err := s.readCatalog(ctx, "movie")
	if err != nil {
		return nil, err
	}
	result := collectionOverview{Shows: len(shows.groups), Movies: len(movies.groups)}
	if s.files != "" {
		// Group the active inventory by the same root and top folder as Files.
		query := `SELECT COUNT(*) FROM (
			SELECT root, substr(path, 1, instr(path, '/') - 1) AS folder
			FROM (` + s.files + `) GROUP BY root, folder)`
		if err := s.db.QueryRowContext(ctx, query).Scan(&result.Folders); err != nil {
			return nil, err
		}
	}
	return result, nil
}
