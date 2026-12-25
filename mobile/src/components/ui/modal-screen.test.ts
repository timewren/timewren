import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { modalScreen } from './modal-screen';

const layout = readFileSync(join(__dirname, '../../app/_layout.tsx'), 'utf8');

describe('modalScreen', () => {
  it('bruger ikke iOS\' eget modallag, som dækker bundark og toasts', () => {
    expect(modalScreen('ios').presentation).toBe('card');
    expect(modalScreen('android').presentation).toBe('modal');
  });

  it('bruges af alle skærme i roden, så ingen sætter iOS-laget direkte', () => {
    expect(layout).not.toMatch(/presentation:/);
    expect(layout.match(/\.\.\.modalScreen\(\)/g)?.length).toBeGreaterThanOrEqual(9);
  });
});
