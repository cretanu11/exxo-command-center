import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins:[react()],
  optimizeDeps:{exclude:['maplibre-gl']},
  server:{host:'127.0.0.1',proxy:{'/api/ollama':{target:'http://127.0.0.1:11434',changeOrigin:true,rewrite:path=>path.replace(/^\/api\/ollama/,'/api')},'/api':{target:'http://127.0.0.1:8787',changeOrigin:true},'/files':{target:'http://127.0.0.1:8787',changeOrigin:true},'/p':{target:'http://127.0.0.1:8787',changeOrigin:true}}}
});
