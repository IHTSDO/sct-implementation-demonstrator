import { Injectable } from '@angular/core';
import { OptTemplate } from '../../shared/openehr/opt-model';

/** Template opened from the person's own file. Kept in memory only, never sent anywhere. */
@Injectable({ providedIn: 'root' })
export class UploadedTemplateStore {
  current: { template: OptTemplate; fileName: string } | null = null;
}
