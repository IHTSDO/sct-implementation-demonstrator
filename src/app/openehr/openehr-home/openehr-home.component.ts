import { Component } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { GUIDE_LINKS } from '../guide-links';
import { SCENARIOS } from '../scenarios';

/**
 * Introduction video at the top of the page: a file in assets (played with <video>) or an embed URL
 * such as 'https://www.youtube-nocookie.com/embed/VIDEO_ID' (shown in an iframe).
 * Leave it empty to show a placeholder that keeps the space.
 */
export const OPENEHR_INTRO_VIDEO = 'assets/openehr/video/openehr-demonstrator-intro.mp4';
export const OPENEHR_INTRO_POSTER = 'assets/openehr/video/openehr-demonstrator-intro.jpg';

/** Landing page of the openEHR demo: the scenarios, the three views, and where to learn more. */
@Component({
  selector: 'app-openehr-home',
  templateUrl: './openehr-home.component.html',
  styleUrls: ['./openehr-home.component.css'],
  standalone: false,
})
export class OpenehrHomeComponent {
  readonly scenarios = SCENARIOS;
  readonly videoFile = /\.(mp4|webm)$/i.test(OPENEHR_INTRO_VIDEO) ? OPENEHR_INTRO_VIDEO : null;
  readonly poster = OPENEHR_INTRO_POSTER;
  readonly videoUrl: SafeResourceUrl | null;

  /** The three views of every scenario; keys match the scenario page's panels. */
  readonly views = [
    { key: 'screen', icon: 'desktop_windows', tone: 'inst' },
    { key: 'model', icon: 'view_quilt', tone: 'def' },
    { key: 'flow', icon: 'send', tone: 'msg' },
  ];

  readonly guide = GUIDE_LINKS;

  constructor(sanitizer: DomSanitizer) {
    // Only a constant from this file is trusted, never user input.
    this.videoUrl = OPENEHR_INTRO_VIDEO && !this.videoFile ? sanitizer.bypassSecurityTrustResourceUrl(OPENEHR_INTRO_VIDEO) : null;
  }
}
