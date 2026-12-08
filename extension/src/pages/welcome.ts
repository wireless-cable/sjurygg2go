// First-run page (REQ-UI-030, mockup 7).
import { bindSettings } from './common.ts';
import { showChecks } from './conn.ts';

void bindSettings();
document.getElementById('done')!.addEventListener('click', () => window.close());
void showChecks();
