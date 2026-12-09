import { build } from 'esbuild';
const code = String(parseInt(process.env.VERSION_CODE, 10) || 0);
const name = process.env.VERSION_NAME || (code !== '0' ? `1.0.${code}` : 'dev');
await build({
  entryPoints: ['src/app.js'], bundle: true, minify: true, target: 'es2020', outfile: 'www/app.js',
  define: { __VERSION_CODE__: code, __VERSION_NAME__: JSON.stringify(name) }
});
