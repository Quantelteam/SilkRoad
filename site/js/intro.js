// The 30-second intro video in the header. Nothing shows until assets/intro.mp4
// actually loads, so the page looks finished before the video is exported.
// It plays muted while on screen, at every width, with its own Pause and Sound buttons.
import { byId } from './dom.js';
import { t } from './i18n.js';
import { country } from './country.js';

// Thailand gets its own cut: from Kazakhstan to "Now in Thailand", with Minerva and Gamma.
const SRC = country === 'TH' ? 'assets/intro-th.mp4' : 'assets/intro.mp4';
const POSTER = country === 'TH' ? 'assets/intro-th-poster.jpg' : 'assets/intro-poster.jpg';
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

const figure = byId('intro');
const video = /** @type {HTMLVideoElement} */ (byId('intro-video'));
const toggle = byId('intro-toggle');
const sound = byId('intro-sound');
const openBtn = byId('intro-open');
const dialog = /** @type {HTMLDialogElement} */ (byId('intro-dialog'));
const dialogVideo = /** @type {HTMLVideoElement} */ (byId('intro-dialog-video'));

let userPaused = reduceMotion.matches; // people who asked for less motion start it themselves
// Phones on a data saver don't autoplay the 2 MB clip; the Play button still works.
const saveData = Boolean(/** @type {any} */ (navigator).connection?.saveData);

video.addEventListener('loadeddata', () => {
  watchVisibility();
  sync();
}, { once: true });
// A missing file hides the intro again.
video.addEventListener('error', () => { figure.hidden = true; openBtn.hidden = true; }, { once: true });

/** Plays only while the video is on screen. */
function watchVisibility() {
  if (!('IntersectionObserver' in window)) return playIfAllowed(true);
  new IntersectionObserver(([entry]) => playIfAllowed(entry.isIntersecting), { threshold: 0.4 }).observe(video);
}

function playIfAllowed(visible) {
  if (visible && !userPaused && !saveData) video.play().catch(() => { userPaused = true; sync(); });
  else video.pause();
}

// Small round icon buttons; the words stay in aria-label and the tooltip.
const ICONS = {
  pause: 'M7 5h3v14H7zM14 5h3v14h-3z',
  play: 'M8 5v14l11-7z',
  muted: 'M4 9v6h4l5 4V5L8 9H4zm12.6 3 2.7-2.7-1.4-1.4L15.2 10.6 12.5 7.9l-1.4 1.4 2.7 2.7-2.7 2.7 1.4 1.4 2.7-2.7 2.7 2.7 1.4-1.4z',
  sound: 'M4 9v6h4l5 4V5L8 9H4zm11.5 3A4.5 4.5 0 0 0 13 8v8a4.5 4.5 0 0 0 2.5-4zM13 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z',
};

function setIcon(button, icon, label) {
  const ns = 'http://www.w3.org/2000/svg';
  const svgEl = document.createElementNS(ns, 'svg');
  svgEl.setAttribute('viewBox', '0 0 24 24');
  svgEl.setAttribute('width', '18');
  svgEl.setAttribute('height', '18');
  svgEl.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[icon]);
  path.setAttribute('fill', 'currentColor');
  svgEl.append(path);
  button.replaceChildren(svgEl);
  button.setAttribute('aria-label', label);
  button.title = label;
}

function sync() {
  const playing = !video.paused;
  setIcon(toggle, playing ? 'pause' : 'play', playing ? t('intro.pause') : t('intro.play'));
  toggle.setAttribute('aria-pressed', String(!playing));
  setIcon(sound, video.muted ? 'muted' : 'sound', video.muted ? t('intro.soundOn') : t('intro.soundOff'));
  sound.setAttribute('aria-pressed', String(!video.muted));
}

video.addEventListener('play', sync);
video.addEventListener('pause', sync);

toggle.addEventListener('click', () => {
  if (!video.src) video.src = SRC;
  userPaused = !video.paused;
  if (userPaused) video.pause();
  else video.play().catch(() => {});
});

sound.addEventListener('click', () => {
  video.muted = !video.muted;
  if (!video.muted && video.paused) { userPaused = false; video.play().catch(() => {}); }
  sync();
});


// Narrow screens: open the video in a dialog, with sound and the browser's own controls.
openBtn.addEventListener('click', () => {
  if (!dialogVideo.src) dialogVideo.src = SRC;
  video.pause();
  dialog.showModal();
  dialogVideo.play().catch(() => {});
});
byId('intro-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
dialog.addEventListener('close', () => dialogVideo.pause());

// Nothing loads until the video comes near the screen: then the poster, and the
// 1.6 MB clip too, unless the phone is on a slow or data-saving connection, where
// the clip waits for the Play button.
const connection = /** @type {any} */ (navigator).connection;
const slow = saveData || /(^|-)2g$|^3g$/.test(connection?.effectiveType ?? '');
figure.hidden = false;
openBtn.hidden = false;
sync();
function comeNear() {
  video.poster = POSTER;
  dialogVideo.poster = POSTER;
  if (!slow) video.src = SRC;
}
if ('IntersectionObserver' in window) {
  const near = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    near.disconnect();
    comeNear();
  }, { rootMargin: '150px 0px' });
  near.observe(figure);
} else {
  comeNear();
}
