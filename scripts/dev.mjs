import {spawn} from 'node:child_process';
const children=[spawn(process.execPath,['server.mjs'],{stdio:'inherit'}),spawn('node',['node_modules/vite/bin/vite.js','--host','127.0.0.1'],{stdio:'inherit'})];
const stop=()=>{for(const child of children) child.kill('SIGTERM')};
process.on('SIGINT',stop);process.on('SIGTERM',stop);
for(const child of children) child.on('exit',code=>{if(code) process.exitCode=code});
