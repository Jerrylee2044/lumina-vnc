export interface VncKey {
  keysym: number;
  code: string;
}

export const VNC_KEYS = {
  ctrl: { keysym: 0xffe3, code: 'ControlLeft' },
  alt: { keysym: 0xffe9, code: 'AltLeft' },
  shift: { keysym: 0xffe1, code: 'ShiftLeft' },
  super: { keysym: 0xffeb, code: 'MetaLeft' },
  tab: { keysym: 0xff09, code: 'Tab' },
  esc: { keysym: 0xff1b, code: 'Escape' },
  del: { keysym: 0xffff, code: 'Delete' },
  f4: { keysym: 0xffc1, code: 'F4' },
  print: { keysym: 0xff61, code: 'PrintScreen' },
  backspace: { keysym: 0xff08, code: 'Backspace' },
  enter: { keysym: 0xff0d, code: 'Enter' },
} satisfies Record<string, VncKey>;

export interface SpecialKeyAction {
  id: string;
  label: string;
  hint: string;
  chord: VncKey[];
}

export const SPECIAL_KEY_ACTIONS: SpecialKeyAction[] = [
  { id: 'alt-tab', label: 'Alt + Tab', hint: '切换窗口', chord: [VNC_KEYS.alt, VNC_KEYS.tab] },
  { id: 'alt-f4', label: 'Alt + F4', hint: '关闭窗口', chord: [VNC_KEYS.alt, VNC_KEYS.f4] },
  { id: 'super', label: 'Super', hint: '开始菜单', chord: [VNC_KEYS.super] },
  { id: 'esc', label: 'Esc', hint: '退出全屏 / 取消', chord: [VNC_KEYS.esc] },
  { id: 'print', label: 'Print Screen', hint: '截屏键', chord: [VNC_KEYS.print] },
  { id: 'backspace', label: 'Backspace', hint: '退格', chord: [VNC_KEYS.backspace] },
];

export function sendChord(sendKey: (keysym: number, code: string, down?: boolean) => void, chord: VncKey[]): void {
  for (const key of chord) sendKey(key.keysym, key.code, true);
  for (let i = chord.length - 1; i >= 0; i -= 1) sendKey(chord[i].keysym, chord[i].code, false);
}
