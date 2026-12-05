// window.viz: the API the pages use, on top of Tauri (the backend is src-tauri/src/main.rs).
// Kept in the same shape the Electron preload had, so the pages barely changed.
(() => {
  const T = window.__TAURI__;
  const invoke = T.core.invoke;
  const on = (name, cb) => T.event.listen(name, e => cb(e.payload));
  // tracks are played straight from disk through the asset protocol (scope = the music root)
  const withUrl = t => ({ ...t, url: T.core.convertFileSrc(t.path) });

  window.viz = {
    onSettings(cb) {
      on('settings', cb);
      invoke('get_view').then(cb);
    },
    update: patch => invoke('update_settings', { patch }),
    menu: () => invoke('show_menu'),
    openSettings: () => invoke('open_settings_cmd'),
    dragStart: () => T.window.getCurrentWindow().startDragging(),
    ready: () => invoke('ready'),
    // regions that take the mouse; everywhere else clicks go through to the desktop
    setHitRects: rects => invoke('set_hit_rects', { rects }),
    onHover: cb => on('hover', cb),
    onAudio: cb => on('audio', cb),

    // settings window
    closeSettings: () => invoke('close_settings'),
    minimizeSettings: () => T.window.getCurrentWindow().minimize(),
    resetPosition: () => invoke('reset_position_cmd'),
    setLogin: on => invoke('set_login_cmd', { on }),

    // player
    onPlayerCmd: cb => on('player-cmd', cb),
    playerPlaying: playing => invoke('player_playing', { playing }),
    listDir: dir => invoke('music_list', { dir: dir || null }).then(r => (r.files ? { ...r, files: r.files.map(withUrl) } : r)),
    collect: dir => invoke('music_collect', { dir }).then(ts => ts.map(withUrl)),
    meta: file => invoke('music_meta', { file }),
    durations: files => invoke('music_durations', { files }),
    chooseRoot: () => invoke('choose_root_cmd'),

    // other players through Windows media controls (SMTC)
    onMedia(cb) {
      on('media', cb);
      invoke('media_now').then(cb);
    },
    mediaCmd: (action, value) => invoke('media_cmd', { action, value: value ?? null }),
  };
})();
