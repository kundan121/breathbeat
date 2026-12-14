// Bundles the renderer(s) (browser) and the preload (sandboxed, electron external).
'use strict';

const esbuild = require('esbuild');

const renderers = [['src/renderer/game.js', 'dist/game.js']];

Promise.all([
    ...renderers.map(([entry, outfile]) => esbuild.build({
        entryPoints: [entry],
        bundle: true,
        outfile,
        platform: 'browser',
        format: 'iife',
        logLevel: 'warning',
    })),
    esbuild.build({
        entryPoints: ['src/preload.js'],
        bundle: true,
        outfile: 'dist/preload.js',
        platform: 'node',
        format: 'cjs',
        external: ['electron'],
        logLevel: 'warning',
    }),
]).catch((err) => {
    console.error(err);
    process.exit(1);
});
