const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { installApplicationMenu } = require('../src/main/app-menu');
test('Mac menu has no native W shortcut', {skip: process.platform !== 'darwin'}, () => {
  let menu;
  installApplicationMenu({Menu:{ buildFromTemplate: t=>t, setApplicationMenu: t=>{menu=t;} }}, { onQuit(){}, onCloseTerminal(){} });
  assert.equal(menu.flatMap(x=>x.submenu).find(x=>x.label==='Zamknij terminal').accelerator, undefined);
});
test('last idle session requires consent and cancellation keeps it alive', async () => {
  const script = fs.readFileSync('src/renderer/terminal-panes.js','utf8');
  const session = {id:'a'};
  let prompts=0, closes=0;
  const window = { tabsApi:{sessions:new Map([['a',session]]),allSessions:()=>[session]}, agentStatusApi:{isSessionBusy:()=>false}, confirmDialogApi:{show:()=>{prompts++;return false;}} };
  const ctx={window,closeTTYSession:()=>closes++};
  vm.runInNewContext(script.slice(script.indexOf('function confirmTTYCloseQuestion'),script.indexOf('async function confirmCloseTTYTab')),ctx);
  await ctx.confirmCloseTTYSession('a');
  assert.deepEqual([prompts, closes],[1,0]);
});
