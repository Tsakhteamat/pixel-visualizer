// ramp: quiet -> loud colors used by every visual mode
const THEMES = {
  wallpaper: {
    void: '#100709', panel: 'rgba(16,7,9,.8)', accent: '#BB33DB', accent2: '#4F24DF',
    text: '#FFFFFF', sub: '#A86394', chip: '#F2A6FF', peak: '#F2A6FF', dim: '#701090',
    ramp: ['#3029E0', '#4F24DF', '#BB33DB', '#F2A6FF', '#FFFFFF'],
  },
  neon: {
    void: '#0c0614', panel: 'rgba(12,6,20,.8)', accent: '#FF2FB8', accent2: '#2FF3FF',
    text: '#FFFFFF', sub: '#FF8BE0', chip: '#FF8BE0', peak: '#B6FF2F', dim: '#3a1450',
    ramp: ['#2FF3FF', '#7A3CFF', '#FF2FB8', '#FF8BE0', '#FFFFFF'],
  },
  mono: {
    void: '#0b0b0b', panel: 'rgba(10,10,10,.78)', accent: '#E8E8E8', accent2: '#5a5a5a',
    text: '#F2F2F2', sub: '#8a8a8a', chip: '#cfcfcf', peak: '#FFFFFF', dim: '#333333',
    ramp: ['#3d3d3d', '#6b6b6b', '#a0a0a0', '#d6d6d6', '#FFFFFF'],
  },
  acid: {
    void: '#050505', panel: 'rgba(5,5,5,.82)', accent: '#C6FF00', accent2: '#4c7a00',
    text: '#F4FFB0', sub: '#8fcc00', chip: '#C6FF00', peak: '#FFFFFF', dim: '#1f3d00',
    ramp: ['#2f5200', '#4c7a00', '#8fcc00', '#C6FF00', '#F4FFB0'],
  },
};
