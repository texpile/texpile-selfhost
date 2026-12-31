// the template as a folder that runs with Node alone: node scripts/pack.mjs [folder]
import { cpSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const out = process.argv[2] ?? at('dist');
const { version } = JSON.parse(readFileSync(at('texpile/package.json'), 'utf8'));
mkdirSync(out, { recursive: true });
cpSync(at('template'), out, { recursive: true });
cpSync(at('LICENSE'), `${out}/LICENSE`);
await build({
	entryPoints: [at('src/index.ts')],
	outfile: `${out}/texpile-server.js`,
	bundle: true,
	platform: 'node',
	format: 'esm',
	target: 'node24',
	alias: {
		$lib: at('texpile/apps/texpile-editor/src/lib'),
		$shared: at('shared'),
		'virtual:bundled-package-ids': at('shared/noBundledPackages.ts')
	},
	define: { __APP_VERSION__: JSON.stringify(version) },
	// ws asks for these two and does without them
	external: ['bufferutil', 'utf-8-validate'],
	banner: { js: "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);" },
	logLevel: 'warning'
});
console.log(out);
