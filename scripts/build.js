const { build } = require('esbuild');
const path = require('path');

const watch = process.argv.includes('--watch');

const options = {
  entryPoints: [path.join(__dirname, '..', 'app', 'renderer.js')],
  bundle: true,
  outfile: path.join(__dirname, '..', 'app', 'bundle.js'),
  platform: 'browser',
  format: 'iife',
  target: 'chrome120',
  sourcemap: false,
  minify: true,
  charset: 'utf8',
  logLevel: 'info',
};

if (watch) {
  build({ ...options, watch: true }).catch(() => process.exit(1));
} else {
  build(options).catch(() => process.exit(1));
}
