// 7x7 pixel icons painted into any element with data-i="<name>".
const Icons = (() => {
  const BITMAPS = {
    prev:    ['1000001', '1000011', '1000111', '1001111', '1000111', '1000011', '1000001'],
    next:    ['1000001', '1100001', '1110001', '1111001', '1110001', '1100001', '1000001'],
    play:    ['0110000', '0111000', '0111100', '0111110', '0111100', '0111000', '0110000'],
    pause:   ['0110110', '0110110', '0110110', '0110110', '0110110', '0110110', '0110110'],
    shuffle: ['1100011', '0010100', '0001000', '0010100', '1100011', '0000000', '0000000'],
    repeat:  ['0111110', '1000001', '1000101', '1000111', '1000001', '0111110', '0000000'],
    repeat1: ['0111110', '1001001', '1011001', '1001001', '1011101', '0111110', '0000000'],
    list:    ['1101111', '0000000', '1101111', '0000000', '1101111', '0000000', '1101111'],
    folder:  ['1110000', '1111111', '1000001', '1000001', '1000001', '1111111', '0000000'],
  };

  function paint(el, color) {
    const bits = BITMAPS[el.dataset.i];
    if (!bits) return;
    let c = el.querySelector('canvas');
    if (!c) { c = document.createElement('canvas'); c.width = 7; c.height = 7; el.replaceChildren(c); }
    const x = c.getContext('2d');
    x.clearRect(0, 0, 7, 7);
    x.fillStyle = color;
    bits.forEach((row, y) => [...row].forEach((b, i) => { if (b === '1') x.fillRect(i, y, 1, 1); }));
  }

  // big buttons sit on the accent color, so their icon uses the dark color
  function paintAll(T) {
    document.querySelectorAll('[data-i]').forEach(el => paint(el, el.classList.contains('big') ? T.void : T.chip));
  }

  return { paintAll };
})();
