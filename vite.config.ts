import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const deny=[
  '.env',
  '.env.*',
  '*.{crt,pem}',
  '**/.git/**',
  '**/data/**',
  '**/.logs/**',
  '**/*.sqlite*',
  '**/*.dpapi',
  '**/*.bak',
  '**/*.tmp',
];

export default defineConfig({
  plugins:[react()],
  server:{host:'127.0.0.1',port:3002,strictPort:true,fs:{strict:true,deny},proxy:{'/api':'http://127.0.0.1:4002'}},
  preview:{host:'127.0.0.1',port:3002,strictPort:true},
});
