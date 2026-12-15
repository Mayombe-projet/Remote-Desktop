import { appendFileSync } from 'node:fs';
import type { InputAction } from './control-session';

/**
 * Pilote d'entrées de l'ordinateur contrôlé. Abstraction remplaçable :
 *  - `NativeInputController` : souris et clavier réels via libnut (cœur natif de Nut.js) ;
 *  - `RecordingInputController` : enregistre les actions dans un fichier (tests automatisés), sans
 *    toucher à la souris ni au clavier de la machine.
 */
export interface InputController {
  execute(action: InputAction): void;
}

/** Sous-ensemble de l'API libnut utilisé (MouseController / KeyboardController). */
interface Libnut {
  moveMouse(x: number, y: number): void;
  mouseToggle(down?: string, button?: string): void;
  scrollMouse(x: number, y: number): void;
  keyToggle(key: string, down: string, modifier?: string | string[]): void;
  typeString(text: string): void;
}

/** Touches spéciales du protocole → noms libnut. */
const SPECIAL: Record<string, string> = {
  Enter: 'enter',
  Escape: 'escape',
  Backspace: 'backspace',
  Tab: 'tab',
  Space: 'space',
  Delete: 'delete',
  Insert: 'insert',
  Home: 'home',
  End: 'end',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Shift: 'shift',
  Control: 'control',
  Alt: 'alt',
  Meta: 'command',
  F1: 'f1',
  F2: 'f2',
  F3: 'f3',
  F4: 'f4',
  F5: 'f5',
  F6: 'f6',
  F7: 'f7',
  F8: 'f8',
  F9: 'f9',
  F10: 'f10',
  F11: 'f11',
  F12: 'f12',
};

/**
 * Traduction d'une touche du protocole pour libnut :
 *  - touche spéciale connue → nom libnut ;
 *  - caractère ASCII imprimable → la touche elle-même (en minuscule : les majuscules viennent de Maj) ;
 *  - autre caractère (é, €…) → saisie de texte à l'appui (aucune touche physique équivalente).
 */
export function mapKey(
  key: string,
): { type: 'toggle'; name: string } | { type: 'text'; text: string } | null {
  const special = SPECIAL[key];
  if (special) return { type: 'toggle', name: special };
  if (key === 'CapsLock') return null; // non pris en charge par libnut : ignorée
  if (key.length === 1 && key.charCodeAt(0) >= 0x21 && key.charCodeAt(0) <= 0x7e) {
    return { type: 'toggle', name: key.toLowerCase() };
  }
  return { type: 'text', text: key };
}

export class NativeInputController implements InputController {
  constructor(private readonly libnut: Libnut) {}

  /** Charge le binding natif de la plateforme (aucune dépendance de traitement d'image). */
  static load(): NativeInputController {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const libnut = require(`@nut-tree-fork/libnut-${process.platform}`) as Libnut;
    return new NativeInputController(libnut);
  }

  execute(action: InputAction): void {
    switch (action.kind) {
      case 'move':
        this.libnut.moveMouse(action.x, action.y);
        return;
      case 'button':
        this.libnut.mouseToggle(action.down ? 'down' : 'up', action.button);
        return;
      case 'scroll':
        this.libnut.scrollMouse(action.dx, action.dy);
        return;
      case 'key': {
        const mapped = mapKey(action.key);
        if (!mapped) return;
        if (mapped.type === 'toggle') this.libnut.keyToggle(mapped.name, action.down ? 'down' : 'up');
        else if (action.down) this.libnut.typeString(mapped.text);
        return;
      }
    }
  }
}

export class RecordingInputController implements InputController {
  constructor(private readonly file: string) {}

  execute(action: InputAction): void {
    appendFileSync(this.file, `${JSON.stringify({ at: Date.now(), ...action })}\n`);
  }
}

/**
 * Choix du pilote. `BUREAU_INPUT_DRIVER=record:<fichier>` n'est accepté que dans une application non
 * empaquetée (développement et tests).
 */
export function createInputController(driver: string | undefined, packaged: boolean): InputController {
  if (driver?.startsWith('record:') && !packaged)
    return new RecordingInputController(driver.slice('record:'.length));
  return NativeInputController.load();
}
