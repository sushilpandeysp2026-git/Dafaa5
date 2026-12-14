import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig, type Plugin } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function copyDirRecursiveSync(srcDir: string, destDir: string) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursiveSync(srcPath, destPath);
    } else if (entry.isFile()) {
      if (fs.existsSync(destPath)) {
        const sStat = fs.statSync(srcPath);
        const dStat = fs.statSync(destPath);
        if (sStat.size === dStat.size && sStat.mtimeMs <= dStat.mtimeMs) continue;
      }
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function copyRepoDataToPublicPlugin(): Plugin {
  const syncFiles = () => {
    const dataDir = path.resolve(__dirname, 'data');
    const publicDataDir = path.resolve(__dirname, 'public', 'data');
    for (const fileName of [
      'summaries.json',
      'pdfs.json',
      'pdf_voice_index.json',
      'updafa_inventory.json',
      'sabdakosh.json',
      'cleanup-report.json',
    ]) {
      const src = path.join(dataDir, fileName);
      const dest = path.join(publicDataDir, fileName);
      try {
        if (!fs.existsSync(src)) continue;
        fs.mkdirSync(publicDataDir, { recursive: true });
        if (fs.existsSync(dest)) {
          const sStat = fs.statSync(src);
          const dStat = fs.statSync(dest);
          if (sStat.size === dStat.size && sStat.mtimeMs <= dStat.mtimeMs) continue;
        }
        fs.copyFileSync(src, dest);
      } catch {
        // non-fatal
      }
    }

    try {
      copyDirRecursiveSync(
        path.join(dataDir, 'summary-shards'),
        path.join(publicDataDir, 'summary-shards')
      );
    } catch {
      // non-fatal
    }

    try {
      const allRowsSrc = path.resolve(__dirname, 'src', 'data', 'all_rows.json');
      const allRowsDest = path.join(publicDataDir, 'all_rows.json');
      if (fs.existsSync(allRowsSrc)) {
        fs.mkdirSync(publicDataDir, { recursive: true });
        const sStat = fs.statSync(allRowsSrc);
        const needsCopy =
          !fs.existsSync(allRowsDest) ||
          fs.statSync(allRowsDest).size !== sStat.size ||
          sStat.mtimeMs > fs.statSync(allRowsDest).mtimeMs;
        if (needsCopy) fs.copyFileSync(allRowsSrc, allRowsDest);
      }
    } catch {
      // non-fatal
    }

    const pdfjsBase = path.resolve(__dirname, 'node_modules', 'pdfjs-dist');
    const publicPdfjsBase = path.resolve(__dirname, 'public', 'pdfjs');
    for (const subDir of ['cmaps', 'standard_fonts', 'wasm']) {
      try {
        copyDirRecursiveSync(path.join(pdfjsBase, subDir), path.join(publicPdfjsBase, subDir));
      } catch {
        // non-fatal
      }
    }
  };
  return {
    name: 'copy-repo-data-to-public',
    buildStart() {
      syncFiles();
    },
    closeBundle() {
      // Strip workspace-only screen recordings/screenshots from production dist/ output (~91MB savings)
      const distDebugAssets = path.resolve(__dirname, 'dist', 'assets', 'aistudio');
      try {
        if (fs.existsSync(distDebugAssets)) {
          fs.rmSync(distDebugAssets, { recursive: true, force: true });
        }
      } catch {
        // non-fatal
      }
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [copyRepoDataToPublicPlugin(), react(), tailwindcss()],
    worker: {
      format: 'es',
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
      dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    },
    optimizeDeps: {
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'lucide-react',
        'fuse.js',
        'marked',
        'firebase/app',
        'firebase/auth',
        'firebase/firestore',
        'pdfjs-dist',
        'pdf-lib',
        'xlsx',
      ],
      exclude: ['@huggingface/transformers'],
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/firebase')) return 'vendor-firebase';
            if (id.includes('node_modules/pdfjs-dist')) return 'vendor-pdfjs';
            if (id.includes('node_modules/xlsx')) return 'vendor-xlsx';
            if (id.includes('node_modules/lucide-react')) return 'vendor-icons';
            if (id.includes('src/data/all_rows.json')) return 'legal-rows-data';
            if (id.includes('src/data/verified_summary_repairs.json')) {
              return 'verified-repairs-data';
            }
            if (id.includes('src/data/documents_summary.json')) {
              return 'documents-summary';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch:
        process.env.DISABLE_HMR === 'true'
          ? null
          : {
              ignored: [
                '**/public/pdfs/**',
                '**/public/pdfjs/**',
                '**/public/data/**',
                '**/data/**',
                '**/backups/**',
                '**/dist/**',
                '**/submissions_pending/**',
              ],
            },
    },
  };
});
