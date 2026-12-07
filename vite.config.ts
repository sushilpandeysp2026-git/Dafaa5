import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig, type Plugin } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function copyRepoDataToPublicPlugin(): Plugin {
  const syncFiles = () => {
    const dataDir = path.resolve(__dirname, 'data');
    const publicDataDir = path.resolve(__dirname, 'public', 'data');
    for (const fileName of ['summaries.json', 'pdfs.json', 'updafa_inventory.json']) {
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
  };
  return {
    name: 'copy-repo-data-to-public',
    buildStart() {
      syncFiles();
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [copyRepoDataToPublicPlugin(), react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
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
