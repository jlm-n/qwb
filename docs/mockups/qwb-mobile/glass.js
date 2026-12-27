(() => {
  'use strict';

  const base = window.QWB.variant;
  const device = document.querySelector('#device');
  const toggle = document.querySelector('#glass');
  const description = document.querySelector('#glass-description');
  const params = new URLSearchParams(location.search);
  let enabled = params.get('appearance') === 'glass';

  // Representative hues sampled from the six cells of artwork.jpg.
  const posterHues = [227, 183, 251, 85, 254, 211];
  const mediaViews = new Set(['tv-detail', 'movie-detail', 'youtube-detail', 'episode']);

  function applyPoster({screen, body}) {
    device.removeAttribute('data-poster-theme');
    device.style.removeProperty('--poster-hue');
    if (!enabled) return;

    const feature = body.querySelector('.n-hero-feature');
    const hero = body.querySelector('.q-detail-summary .q-card:has(.q-hero), .n-episode-hero');
    const card = mediaViews.has(screen.id) ? hero : feature;
    const poster = card?.querySelector('[data-artwork]');
    if (!poster) return;
    const hue = posterHues[Number(poster.dataset.artwork)];
    if (hue === undefined) return;

    card.dataset.glassPoster = '';
    card.style.setProperty('--poster-hue', hue);
    card.style.setProperty('--poster-x', poster.style.getPropertyValue('--x'));
    card.style.setProperty('--poster-y', poster.style.getPropertyValue('--y'));
    if (mediaViews.has(screen.id)) {
      device.dataset.posterTheme = '';
      device.style.setProperty('--poster-hue', hue);
    }
  }

  function showDesign() {
    device.dataset.appearance = enabled ? 'glass' : 'classic';
    toggle.setAttribute('aria-pressed', String(enabled));
    description.hidden = !enabled;
  }

  if (params.get('theme') === 'dark') {
    device.dataset.theme = 'dark';
    const theme = document.querySelector('#theme');
    theme.setAttribute('aria-pressed', 'false');
    theme.textContent = 'Thème clair';
  }

  let currentView;
  window.QWB.variant = {
    ...base,
    present(context) {
      base.present(context);
      currentView = context;
      applyPoster(context);
    },
  };
  toggle.addEventListener('click', () => {
    enabled = !enabled;
    const url = new URL(location.href);
    if (enabled) url.searchParams.set('appearance', 'glass');
    else url.searchParams.delete('appearance');
    history.replaceState(null, '', url);
    showDesign();
    if (currentView) applyPoster(currentView);
  });
  showDesign();
})();
