package trackers

// CanCrossSeedTo reports whether the release's tracker is distinct from the known sources.
func (service *Service) CanCrossSeedTo(name string, hosts []string) bool {
	for _, site := range service.sites {
		if site.name == name {
			return !usesTracker(site, hosts)
		}
	}
	return false
}
