(function () {
  const AUDIO_CACHE = 'reconnexion-audiobooks-v1';
  const PREFS_KEY = 'reconnexion_audio_preferences_v1';
  const CATALOG = window.RECONNEXION_AUDIO || {};
  const activeDownloads = new Map();

  const LABELS = {
    empty: 'Média non téléchargé',
    downloading: 'Téléchargement en cours',
    ready: 'Audio téléchargé et prêt à l’écoute !'
  };

  function readPrefs() {
    try {
      return JSON.parse(localStorage.getItem(PREFS_KEY)) || { selected: [], started: [], keep: [], autoRemove: false };
    } catch (_) {
      return { selected: [], started: [], keep: [], autoRemove: false };
    }
  }

  function savePrefs(prefs) {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }

  function urlFor(key) {
    return new URL(CATALOG[key] || '', location.href).href;
  }

  function getAudioCache() {
    return caches.open(AUDIO_CACHE);
  }

  async function isCached(key) {
    const cache = await getAudioCache();
    return !!(await cache.match(urlFor(key)));
  }

  function setButtonState(button, state) {
    const text = LABELS[state];
    button.textContent = text;
    button.setAttribute('aria-label', text);
    button.setAttribute('aria-pressed', String(state !== 'empty'));
    button.setAttribute('aria-busy', String(state === 'downloading'));
    button.dataset.state = state;
    button.classList.toggle('is-cached', state === 'ready');
    button.classList.toggle('is-downloading', state === 'downloading');
  }

  async function refreshTrackButtons(key) {
    let cached = false;
    try {
      cached = await isCached(key);
    } catch (error) {
      console.warn('État du cache audio indisponible :', error);
    }
    const state = activeDownloads.has(key) ? 'downloading' : (cached ? 'ready' : 'empty');
    document.querySelectorAll('audio[data-audio-key]').forEach(audio => {
      if (audio.dataset.audioKey !== key) return;
      const button = audio.closest('.audiobook-player')?.querySelector('.offline-audio-toggle');
      if (button) setButtonState(button, state);
    });
  }

  function refreshAllButtons() {
    document.querySelectorAll('audio[data-audio-key]').forEach(audio => {
      refreshTrackButtons(audio.dataset.audioKey);
    });
  }

  function abortError() {
    try {
      return new DOMException('Téléchargement interrompu', 'AbortError');
    } catch (_) {
      const error = new Error('Téléchargement interrompu');
      error.name = 'AbortError';
      return error;
    }
  }

  async function downloadTrack(key) {
    if (!CATALOG[key]) throw new Error('Piste inconnue');
    const existing = activeDownloads.get(key);
    if (existing) return existing.promise;

    const state = { controller: new AbortController(), promise: null };
    activeDownloads.set(key, state);
    state.promise = (async () => {
      try {
        if (await isCached(key)) return;
        const response = await fetch(urlFor(key), {
          cache: 'no-store',
          signal: state.controller.signal
        });
        if (!response.ok || response.type === 'opaque') {
          throw new Error(`Téléchargement impossible (${response.status || 'réseau'})`);
        }
        const cache = await getAudioCache();
        await cache.put(urlFor(key), response.clone());
        if (state.controller.signal.aborted) {
          await cache.delete(urlFor(key));
          throw abortError();
        }
        const prefs = readPrefs();
        prefs.started = [...new Set([...prefs.started, key])];
        savePrefs(prefs);
      } finally {
        if (activeDownloads.get(key) === state) activeDownloads.delete(key);
        refreshTrackButtons(key);
      }
    })();
    refreshTrackButtons(key);
    return state.promise;
  }

  async function cancelDownload(key) {
    const state = activeDownloads.get(key);
    if (!state) return;
    state.controller.abort();
    try {
      await state.promise;
    } catch (_) {
      // L’annulation est l’action attendue lorsque le bouton est activé pendant le transfert.
    }
    await refreshTrackButtons(key);
  }

  async function removeTrack(key, clearPreferences = true) {
    await cancelDownload(key);
    const cache = await getAudioCache();
    await cache.delete(urlFor(key));
    if (clearPreferences) {
      const prefs = readPrefs();
      prefs.keep = prefs.keep.filter(item => item !== key);
      prefs.selected = prefs.selected.filter(item => item !== key);
      savePrefs(prefs);
    }
    await refreshTrackButtons(key);
  }

  function rememberStarted(key) {
    const prefs = readPrefs();
    prefs.started = [...new Set([...prefs.started, key])];
    savePrefs(prefs);
  }

  function showDownloadError(button, error) {
    if (error?.name === 'AbortError') return;
    console.warn('Téléchargement audio impossible :', error);
    if (button) button.title = `Téléchargement impossible : ${error.message || 'erreur réseau'}`;
  }

  async function toggleTrack(key, button) {
    const active = activeDownloads.get(key);
    if (active) {
      await cancelDownload(key);
      return;
    }

    let cached = false;
    try {
      cached = await isCached(key);
    } catch (error) {
      showDownloadError(button, error);
      return;
    }

    // Un second clic peut survenir pendant la vérification asynchrone du cache.
    if (activeDownloads.has(key)) {
      await cancelDownload(key);
      return;
    }
    if (cached) {
      try {
        await removeTrack(key);
      } catch (error) {
        showDownloadError(button, error);
      }
      return;
    }

    rememberStarted(key);
    try {
      await downloadTrack(key);
    } catch (error) {
      showDownloadError(button, error);
    }
  }

  function ensurePreferencesDialog() {
    let dialog = document.getElementById('audio-preferences-dialog');
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.id = 'audio-preferences-dialog';
    dialog.className = 'audio-preferences-dialog';
    dialog.innerHTML = `<form method="dialog"><h3>Préférences de sauvegarde</h3><label class="audio-auto-remove-label"><input type="checkbox" id="audio-dialog-auto-remove"> Supprimer automatiquement après écoute</label><div class="audio-preferences-dialog-actions"><button value="save" id="audio-dialog-save">Enregistrer</button><button value="cancel">Fermer</button></div></form>`;
    document.body.append(dialog);
    const input = dialog.querySelector('#audio-dialog-auto-remove');
    dialog.addEventListener('close', () => {
      if (dialog.returnValue !== 'save') return;
      const prefs = readPrefs();
      prefs.autoRemove = input.checked;
      savePrefs(prefs);
      refreshAllButtons();
      document.querySelectorAll('#audio-auto-remove').forEach(node => { node.checked = prefs.autoRemove; });
    });
    return dialog;
  }

  function openPreferences() {
    const dialog = ensurePreferencesDialog();
    dialog.querySelector('#audio-dialog-auto-remove').checked = !!readPrefs().autoRemove;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else alert('Utilise la case « Supprimer automatiquement après écoute » dans le panneau de gestion des audiobooks du Cycle 1.');
  }

  function initPlayer(audio) {
    if (audio.dataset.offlineBound === 'true') return;
    const key = audio.dataset.audioKey;
    if (!key || !CATALOG[key]) return;
    audio.dataset.offlineBound = 'true';

    const controls = document.createElement('div');
    controls.className = 'offline-audio-controls';
    controls.innerHTML = `
      <button type="button" class="offline-audio-toggle" data-state="empty" aria-pressed="false" aria-live="polite">${LABELS.empty}</button>
      <details class="offline-audio-menu">
        <summary aria-label="Options de sauvegarde pour cet audiobook" title="Options de sauvegarde">⋯</summary>
        <div class="offline-audio-menu-content">
          <button type="button" data-audio-action="keep">Garder cet audiobook</button>
          <button type="button" data-audio-action="preferences">Gérer mes préférences de sauvegarde</button>
          <button type="button" data-audio-action="delete">Supprimer cet audiobook</button>
        </div>
      </details>`;
    audio.insertAdjacentElement('afterend', controls);

    const toggle = controls.querySelector('.offline-audio-toggle');
    toggle.addEventListener('click', () => toggleTrack(key, toggle));
    controls.querySelector('[data-audio-action="keep"]').addEventListener('click', async event => {
      const prefs = readPrefs();
      prefs.keep = [...new Set([...prefs.keep, key])];
      savePrefs(prefs);
      event.currentTarget.closest('details').open = false;
      try {
        await downloadTrack(key);
      } catch (error) {
        showDownloadError(toggle, error);
      }
    });
    controls.querySelector('[data-audio-action="preferences"]').addEventListener('click', event => {
      event.currentTarget.closest('details').open = false;
      openPreferences();
    });
    controls.querySelector('[data-audio-action="delete"]').addEventListener('click', async event => {
      event.currentTarget.closest('details').open = false;
      try {
        await removeTrack(key);
      } catch (error) {
        showDownloadError(toggle, error);
      }
    });

    audio.addEventListener('play', () => {
      rememberStarted(key);
      isCached(key).then(cached => {
        if (!cached) return downloadTrack(key);
      }).catch(error => showDownloadError(toggle, error));
    });
    audio.addEventListener('ended', async () => {
      const prefs = readPrefs();
      if (prefs.autoRemove && !prefs.keep.includes(key)) {
        try {
          await removeTrack(key, false);
        } catch (error) {
          showDownloadError(toggle, error);
        }
      }
    });

    refreshTrackButtons(key);
  }

  async function downloadKeys(keys, button) {
    const unique = [...new Set(keys)].filter(key => CATALOG[key]);
    if (!unique.length) {
      alert('Sélectionne au moins un audiobook.');
      return;
    }
    button.disabled = true;
    const label = button.textContent;
    const prefs = readPrefs();
    prefs.started = [...new Set([...prefs.started, ...unique])];
    savePrefs(prefs);
    for (let i = 0; i < unique.length; i++) {
      button.textContent = `Téléchargement ${i + 1}/${unique.length}…`;
      try {
        await downloadTrack(unique[i]);
      } catch (error) {
        if (error?.name !== 'AbortError') console.warn('Audiobook non mis en cache :', unique[i], error);
      }
    }
    button.disabled = false;
    button.textContent = label;
  }

  function initManager() {
    const root = document.querySelector('[data-audio-offline-manager]');
    if (!root || root.dataset.bound === 'true') return;
    root.dataset.bound = 'true';
    const prefs = readPrefs();
    const auto = root.querySelector('#audio-auto-remove');
    if (auto) {
      auto.checked = !!prefs.autoRemove;
      auto.addEventListener('change', () => {
        const next = readPrefs();
        next.autoRemove = auto.checked;
        savePrefs(next);
        refreshAllButtons();
      });
    }
    root.querySelector('[data-audio-download="all"]')?.addEventListener('click', event => {
      const next = readPrefs();
      next.started = [...new Set([...next.started, ...Object.keys(CATALOG)])];
      savePrefs(next);
      downloadKeys(Object.keys(CATALOG), event.currentTarget);
    });
    root.querySelector('[data-audio-download="selected"]')?.addEventListener('click', event => {
      downloadKeys(readPrefs().selected, event.currentTarget);
    });
  }

  function scan() {
    document.querySelectorAll('audio[data-audio-key]').forEach(initPlayer);
    initManager();
  }

  function start() {
    scan();
    new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
