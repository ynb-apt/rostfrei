// Eingebaute Designs.
//
// `base` ist der Hintergrund des Chats, `text` die Schrift, `accent` die Akzentfarbe.
// Alles Weitere leitet appearance.js daraus ab; `colors` legt einzelne Werte fest und
// heißt wie die CSS-Variablen ohne `--` (siehe docs/anpassen.md). `pair` nennt das helle
// oder dunkle Gegenstück für den automatischen Wechsel. Namen: `name` für Eigennamen,
// sonst theme.<id> in den Sprachdateien.
//
// Die bekannten Farbwelten nutzen die veröffentlichten Farben der Originale; wo der
// Kontrast für kleine Schrift nicht reicht, steht eine kräftigere Abstufung
// (Hinweise zu den Lizenzen: ui/licenses/THIRD-PARTY.txt):
// - Catppuccin: https://github.com/catppuccin/palette (MIT)
// - Dracula und Alucard: https://draculatheme.com/spec (MIT)
// - Nord: https://www.nordtheme.com (MIT)
// - Gruvbox: https://github.com/morhetz/gruvbox (MIT)
// - Tokyo Night: https://github.com/enkia/tokyo-night-vscode-theme (MIT)
// - Rosé Pine: https://rosepinetheme.com (MIT)
// - Everforest: https://github.com/sainnhe/everforest (MIT)
// - Solarized: https://ethanschoonover.com/solarized (MIT)
// - One Dark und One Light: https://github.com/atom/atom (MIT)

export const THEMES = [
  // Rostfrei; `dark` steht für den ersten Augenblick zusätzlich in app.css
  {
    id: 'dark', pair: 'light', base: '#211d1b', text: '#eee8e3', accent: '#e8590c',
    colors: {
      'bg-0': '#131110', 'bg-1': '#1a1716', 'bg-3': '#2a2522', 'bg-4': '#352f2b', line: '#3a332e',
      'text-2': '#b8ada5', 'text-3': '#877b72', 'code-bg': '#171413',
    },
  },
  {
    id: 'light', pair: 'dark', base: '#fbf9f7', text: '#1f1a17', accent: '#e8590c',
    colors: {
      'bg-0': '#e6e0da', 'bg-1': '#f1ece7', 'bg-3': '#ebe5df', 'bg-4': '#e0d8d0', line: '#d9cfc6',
      'text-2': '#5c524b', 'text-3': '#897e76', 'code-bg': '#f1ece7',
    },
  },
  {
    id: 'amoled', pair: 'light', base: '#000000', text: '#ece6e1', accent: '#e8590c',
    colors: {
      'bg-0': '#000000', 'bg-1': '#000000', 'bg-3': '#141210', 'bg-4': '#1f1c1a', line: '#24201d',
      'text-2': '#aaa098', 'text-3': '#7a7068', 'code-bg': '#0c0b0a',
    },
  },
  { id: 'forest', pair: 'light', base: '#16231e', text: '#e1eee7', accent: '#2fb37f' },
  { id: 'midnight', pair: 'light', base: '#171b2d', text: '#e2e6f6', accent: '#5c7cfa' },
  { id: 'fjord', pair: 'light', base: '#272d38', text: '#e5e9f0', accent: '#81b8d0' },
  { id: 'lavender', pair: 'light', base: '#201a2b', text: '#ece6f7', accent: '#b197fc' },
  { id: 'sepia', pair: 'dark', base: '#f4ecdb', text: '#3b2f22', accent: '#b5621b', colors: { 'text-3': '#847968', 'text-2': '#6b5f50' } },

  // Bekannte Farbwelten
  {
    id: 'mocha', name: 'Catppuccin Mocha', known: true, pair: 'latte', base: '#1e1e2e', text: '#cdd6f4', accent: '#cba6f7',
    colors: {
      'bg-0': '#11111b', 'bg-1': '#181825', 'bg-4': '#313244', 'text-2': '#a6adc8', 'text-3': '#7f849c',
      danger: '#f38ba8', ok: '#a6e3a1', warn: '#f9e2af', 'code-bg': '#11111b',
      'hl-s': '#a6e3a1', 'hl-n': '#fab387', 'hl-k': '#cba6f7', 'hl-a': '#f9e2af', 'hl-f': '#89b4fa', 'hl-t': '#94e2d5',
    },
  },
  {
    id: 'macchiato', name: 'Catppuccin Macchiato', known: true, pair: 'latte', base: '#24273a', text: '#cad3f5', accent: '#c6a0f6',
    colors: {
      'bg-0': '#181926', 'bg-1': '#1e2030', 'bg-4': '#363a4f', 'text-2': '#a5adcb', 'text-3': '#8087a2',
      danger: '#ed8796', ok: '#a6da95', warn: '#eed49f', 'code-bg': '#181926',
      'hl-s': '#a6da95', 'hl-n': '#f5a97f', 'hl-k': '#c6a0f6', 'hl-a': '#eed49f', 'hl-f': '#8aadf4', 'hl-t': '#8bd5ca',
    },
  },
  {
    id: 'frappe', name: 'Catppuccin Frappé', known: true, pair: 'latte', base: '#303446', text: '#c6d0f5', accent: '#ca9ee6',
    colors: {
      'bg-0': '#232634', 'bg-1': '#292c3c', 'bg-4': '#414559', 'text-2': '#a5adce', 'text-3': '#838ba7',
      danger: '#e78284', ok: '#a6d189', warn: '#e5c890', 'code-bg': '#232634',
      'hl-s': '#a6d189', 'hl-n': '#ef9f76', 'hl-k': '#ca9ee6', 'hl-a': '#e5c890', 'hl-f': '#8caaee', 'hl-t': '#81c8be',
    },
  },
  {
    id: 'latte', name: 'Catppuccin Latte', known: true, pair: 'mocha', base: '#eff1f5', text: '#4c4f69', accent: '#8839ef',
    colors: {
      'bg-0': '#dce0e8', 'bg-1': '#e6e9ef', 'bg-3': '#dce0e8', 'bg-4': '#ccd0da', line: '#ccd0da', 'text-2': '#5c5f77', 'text-3': '#6c6f85',
      danger: '#d20f39', ok: '#3f9d2a', warn: '#c67e1a', 'code-bg': '#e6e9ef',
      'hl-s': '#398e26', 'hl-n': '#d55409', 'hl-k': '#8839ef', 'hl-a': '#b07017', 'hl-f': '#1e66f5', 'hl-t': '#168b91',
    },
  },
  {
    id: 'dracula', name: 'Dracula', known: true, pair: 'alucard', base: '#282a36', text: '#f8f8f2', accent: '#bd93f9',
    colors: {
      'bg-0': '#191a21', 'bg-1': '#21222c', 'bg-3': '#343746', 'bg-4': '#424450', line: '#44475a', 'text-3': '#7281ad',
      danger: '#ff5555', ok: '#50fa7b', warn: '#f1fa8c', 'code-bg': '#21222c',
      'hl-s': '#f1fa8c', 'hl-n': '#bd93f9', 'hl-k': '#ff79c6', 'hl-a': '#ffb86c', 'hl-f': '#50fa7b', 'hl-t': '#8be9fd',
    },
  },
  {
    id: 'alucard', name: 'Alucard', known: true, pair: 'dracula', base: '#fffbeb', text: '#1f1f1f', accent: '#644ac9',
    colors: {
      'text-3': '#6c664b', 'code-bg': '#efeddc', line: '#dedccf', 'bg-4': '#dedccf', 'bg-3': '#efeddc', 'bg-1': '#efeddc', 'bg-0': '#e2deca', 'text-2': '#55503b',
      danger: '#cb3a2a', ok: '#14710a', warn: '#846e15',
      'hl-s': '#846e15', 'hl-n': '#644ac9', 'hl-k': '#a3144d', 'hl-a': '#a34d14', 'hl-f': '#14710a', 'hl-t': '#036a96',
    },
  },
  {
    id: 'nord', name: 'Nord', known: true, pair: 'light', base: '#2e3440', text: '#e5e9f0', accent: '#88c0d0',
    colors: {
      'bg-3': '#353c4a', 'bg-4': '#3b4252', line: '#434c5e',
      danger: '#c36a73', ok: '#a3be8c', warn: '#ebcb8b',
      'hl-s': '#a3be8c', 'hl-n': '#b48ead', 'hl-k': '#81a1c1', 'hl-a': '#d08770', 'hl-f': '#88c0d0', 'hl-t': '#8fbcbb',
    },
  },
  {
    id: 'gruvbox', name: 'Gruvbox Dark', known: true, pair: 'gruvbox-light', base: '#282828', text: '#ebdbb2', accent: '#fe8019',
    colors: {
      'bg-0': '#1d2021', 'bg-3': '#32302f', 'bg-4': '#3c3836', line: '#504945', 'text-2': '#bdae93', 'text-3': '#928374',
      danger: '#fb4934', ok: '#b8bb26', warn: '#fabd2f', 'code-bg': '#1d2021',
      'hl-s': '#b8bb26', 'hl-n': '#d3869b', 'hl-k': '#fb4934', 'hl-a': '#fabd2f', 'hl-f': '#8ec07c', 'hl-t': '#83a598',
    },
  },
  {
    id: 'gruvbox-light', name: 'Gruvbox Light', known: true, pair: 'gruvbox', base: '#fbf1c7', text: '#3c3836', accent: '#af3a03',
    colors: {
      'bg-0': '#ebdbb2', 'bg-1': '#f2e5bc', 'bg-3': '#ebdbb2', 'bg-4': '#d5c4a1', line: '#d5c4a1', 'text-2': '#665c54', 'text-3': '#7c6f64',
      danger: '#9d0006', ok: '#79740e', warn: '#b57614', 'code-bg': '#f2e5bc',
      'hl-s': '#79740e', 'hl-n': '#8f3f71', 'hl-k': '#9d0006', 'hl-a': '#aa6f13', 'hl-f': '#427b58', 'hl-t': '#076678',
    },
  },
  {
    id: 'tokyo-night', name: 'Tokyo Night', known: true, pair: 'tokyo-night-light', base: '#1a1b26', text: '#c0caf5', accent: '#7aa2f7',
    colors: {
      'bg-0': '#0c0e14', 'bg-1': '#16161e', 'bg-4': '#292e42', 'text-2': '#a9b1d6', 'text-3': '#737aa2',
      danger: '#f7768e', ok: '#9ece6a', warn: '#e0af68', 'code-bg': '#16161e',
      'hl-s': '#9ece6a', 'hl-n': '#ff9e64', 'hl-k': '#bb9af7', 'hl-a': '#e0af68', 'hl-f': '#7aa2f7', 'hl-t': '#2ac3de',
    },
  },
  {
    id: 'tokyo-night-light', name: 'Tokyo Night Light', known: true, pair: 'tokyo-night', base: '#e6e7ed', text: '#343b59', accent: '#2959aa',
    colors: {
      'text-2': '#575d7a', 'bg-1': '#d6d8df', line: '#c1c2c7', 'text-3': '#707280',
      danger: '#8c4351', ok: '#33635c', warn: '#8f5e15', 'code-bg': '#d6d8df',
      'hl-s': '#33635c', 'hl-n': '#965027', 'hl-k': '#7b43ba', 'hl-a': '#8f5e15', 'hl-f': '#2959aa', 'hl-t': '#006c86',
    },
  },
  {
    id: 'rose-pine', name: 'Rosé Pine', known: true, pair: 'rose-pine-dawn', base: '#191724', text: '#e0def4', accent: '#c4a7e7',
    colors: {
      'bg-3': '#26233a', 'bg-4': '#403d52', line: '#403d52', 'text-2': '#908caa', 'text-3': '#716d89',
      danger: '#eb6f92', ok: '#9ccfd8', warn: '#f6c177', 'code-bg': '#1f1d2e',
      'hl-s': '#f6c177', 'hl-n': '#ebbcba', 'hl-k': '#c4a7e7', 'hl-a': '#ebbcba', 'hl-f': '#eb6f92', 'hl-t': '#9ccfd8',
    },
  },
  {
    id: 'rose-pine-moon', name: 'Rosé Pine Moon', known: true, pair: 'rose-pine-dawn', base: '#232136', text: '#e0def4', accent: '#ea9a97',
    colors: {
      'bg-3': '#2a273f', 'bg-4': '#393552', line: '#44415a', 'text-2': '#908caa', 'text-3': '#75718d',
      danger: '#eb6f92', ok: '#9ccfd8', warn: '#f6c177',
      'hl-s': '#f6c177', 'hl-n': '#ea9a97', 'hl-k': '#c4a7e7', 'hl-a': '#ea9a97', 'hl-f': '#eb6f92', 'hl-t': '#9ccfd8',
    },
  },
  {
    id: 'rose-pine-dawn', name: 'Rosé Pine Dawn', known: true, pair: 'rose-pine', base: '#faf4ed', text: '#464261', accent: '#907aa9',
    colors: {
      'bg-1': '#f2e9e1', 'bg-3': '#f2e9e1', 'bg-4': '#dfdad9', line: '#dfdad9', 'text-2': '#625e7b', 'text-3': '#797593',
      danger: '#b4637a', ok: '#56949f', warn: '#c5842c', 'code-bg': '#f2e9e1',
      'hl-s': '#ab7326', 'hl-n': '#b26c69', 'hl-k': '#8c76a4', 'hl-a': '#b26c69', 'hl-f': '#b4637a', 'hl-t': '#4e8791',
    },
  },
  {
    id: 'everforest', name: 'Everforest Dark', known: true, pair: 'everforest-light', base: '#2d353b', text: '#d3c6aa', accent: '#a7c080',
    colors: {
      'bg-0': '#1e2326', 'bg-1': '#232a2e', 'bg-3': '#343f44', 'bg-4': '#3d484d', line: '#475258', 'text-2': '#9da9a0', 'text-3': '#859289',
      danger: '#e67e80', ok: '#a7c080', warn: '#dbbc7f', 'code-bg': '#232a2e',
      'hl-s': '#a7c080', 'hl-n': '#d699b6', 'hl-k': '#e67e80', 'hl-a': '#dbbc7f', 'hl-f': '#83c092', 'hl-t': '#7fbbb3',
    },
  },
  {
    id: 'everforest-light', name: 'Everforest Light', known: true, pair: 'everforest', base: '#fdf6e3', text: '#4a565d', accent: '#7f9101',
    colors: {
      'bg-0': '#e6e2cc', 'bg-1': '#f4f0d9', 'bg-3': '#efebd4', 'bg-4': '#e0dcc7', line: '#e0dcc7', 'text-2': '#5c6a72', 'text-3': '#708089',
      danger: '#e9504d', ok: '#859701', warn: '#c08a00', 'code-bg': '#f4f0d9',
      'hl-s': '#798a01', 'hl-n': '#c45ca4', 'hl-k': '#e44e4b', 'hl-a': '#a97a00', 'hl-f': '#2e916c', 'hl-t': '#368ab7',
    },
  },
  {
    id: 'solarized', name: 'Solarized Dark', known: true, pair: 'solarized-light', base: '#002b36', text: '#93a1a1', accent: '#268bd2',
    colors: {
      line: '#174652', 'bg-4': '#0b3b48', 'bg-3': '#073642', 'text-2': '#839496', 'text-3': '#687e85',
      danger: '#dd3835', ok: '#859900', warn: '#b58900',
      'hl-s': '#2aa198', 'hl-n': '#d33682', 'hl-k': '#859900', 'hl-a': '#cb4b16', 'hl-f': '#268bd2', 'hl-t': '#b58900',
    },
  },
  {
    id: 'solarized-light', name: 'Solarized Light', known: true, pair: 'solarized', base: '#fdf6e3', text: '#30525c', accent: '#268bd2',
    colors: {
      'bg-0': '#eee8d5', 'bg-3': '#eee8d5', 'text-2': '#586e75', 'text-3': '#657b83',
      danger: '#dc322f', ok: '#849700', warn: '#b58900', 'code-bg': '#eee8d5',
      'hl-s': '#248a83', 'hl-n': '#d33682', 'hl-k': '#748500', 'hl-a': '#cb4b16', 'hl-f': '#2483c5', 'hl-t': '#9d7700',
    },
  },
  {
    id: 'one-dark', name: 'One Dark', known: true, pair: 'one-light', base: '#282c34', text: '#abb2bf', accent: '#61afef',
    colors: {
      'bg-1': '#21252b', 'text-2': '#969dab', 'text-3': '#828997',
      danger: '#e06c75', ok: '#98c379', warn: '#e5c07b', 'code-bg': '#21252b',
      'hl-s': '#98c379', 'hl-n': '#d19a66', 'hl-k': '#c678dd', 'hl-a': '#e5c07b', 'hl-f': '#61afef', 'hl-t': '#56b6c2',
    },
  },
  {
    id: 'one-light', name: 'One Light', known: true, pair: 'one-dark', base: '#fafafa', text: '#383a42', accent: '#4078f2',
    colors: {
      'bg-0': '#e5e5e6', 'bg-1': '#eaeaeb', 'text-2': '#54565f', 'text-3': '#696c77',
      danger: '#e45649', ok: '#50a14f', warn: '#c18401', 'code-bg': '#f0f0f1',
      'hl-s': '#489147', 'hl-n': '#986801', 'hl-k': '#a626a4', 'hl-a': '#b07801', 'hl-f': '#4078f2', 'hl-t': '#0184bc',
    },
  },
];
