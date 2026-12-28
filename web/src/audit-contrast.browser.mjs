import assert from "node:assert/strict";

// Called by the Home harness so all checks share one Vite/Chrome lifecycle.
export async function checkAuditContrast(evaluate, wait) {
  await evaluate(`(async () => {
    const reactModule = await import('/node_modules/.vite/deps/react.js'); const React = reactModule.default ?? reactModule;
    const clientModule = await import('/node_modules/.vite/deps/react-dom_client.js'); const {createRoot} = clientModule.default ?? clientModule;
    const {default: Approval} = await import('/src/components/kokonutui/ai-tool-approval.tsx');
    const {default: Calls} = await import('/src/components/kokonutui/ai-tool-calls.tsx');
    const {default: Diff} = await import('/src/components/kokonutui/ai-diff-review.tsx');
    const host = document.createElement('div'); host.id = 'audit-contrast'; host.className = 'surface'; document.body.append(host);
    window.auditRoot = createRoot(host);
    auditRoot.render(React.createElement(React.Fragment, null,
      React.createElement(Approval, {calls: [{id:'approval',tool:'shell',title:'Run command',input:'git status',destructive:true,state:'approval-requested'},{id:'failed-approval',tool:'shell',title:'Command failed',input:'git status',state:'output-error',output:['Permission denied']}]}),
      React.createElement(Calls, {live:true,calls:[{id:'call',tool:'shell',detail:'git status',state:'input-available'},{id:'failed-call',tool:'shell',detail:'git status',error:'Permission denied',state:'output-error'}]}),
      React.createElement(Diff, {asking:'Review edit',files:[{path:'test.ts',hunks:[{start:1,lines:[{type:'context',text:'context'},{type:'add',text:'added'},{type:'remove',text:'removed'}]}]}]})
    ));
  })()`);
  await wait(`!!document.querySelector('#audit-contrast button')`, 'contrast fixtures');
  const taskResult = await evaluate(`(async () => {
    const original = __TAURI_INTERNALS__.invoke;
    __TAURI_INTERNALS__.invoke = async (command,args) => {
      if(command==='list_dir') return [];
      if(command==='read_text') return args.path.endsWith('tasks.json') ? JSON.stringify({tasks:[null,{label:'bad',command:'echo',args:'bad'},{label:'good',command:'echo',args:['hello']}]}) : '{}';
      return original(command,args);
    };
    try { return await (await import('/src/components/tasks.ts')).loadTasks('C:/Tasks'); }
    finally { __TAURI_INTERNALS__.invoke = original; }
  })()`);
  assert.deepEqual(taskResult.tasks.map(x=>x.label), ['good']);
  assert.match(taskResult.error, /Task 1/); assert.match(taskResult.error, /args must be an array/);
  console.log('PASS malformed task entries do not hide later valid tasks');
  const results = [];
  for (const theme of ['minimal','glass','ai']) for (const mode of ['light','dark']) {
    await evaluate(`(() => { document.documentElement.dataset.theme=${JSON.stringify(theme)}; document.documentElement.dataset.mode=${JSON.stringify(mode)}; })()`);
    // Let theme transitions and entrance motion settle before sampling text opacity.
    await evaluate(`new Promise(resolve => setTimeout(resolve, 450))`);
    const samples = await evaluate(`(() => {
      const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
      const rgb = color => { ctx.clearRect(0,0,1,1); ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return Array.from(ctx.getImageData(0,0,1,1).data).map((x,i)=>i===3?x/255:x); };
      const over = (a,b) => [0,1,2].map(i=>a[i]*a[3]+b[i]*(1-a[3])).concat(1);
      const lum = a => a.slice(0,3).map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4}).reduce((s,x,i)=>s+x*[.2126,.7152,.0722][i],0);
      const samples=[];
      for(const el of document.querySelectorAll('#audit-contrast *')) {
        if(!Array.from(el.childNodes).some(n=>n.nodeType===3 && n.textContent.trim()) || !el.getClientRects().length) continue;
        const style=getComputedStyle(el); if(style.visibility==='hidden') continue;
        const ancestors=[];for(let p=el;p;p=p.parentElement) ancestors.unshift(p);
        let bg=rgb(getComputedStyle(document.documentElement).getPropertyValue('--background'));
        for(const p of ancestors) bg=over(rgb(getComputedStyle(p).backgroundColor),bg);
        const fg=rgb(style.color);fg[3]*=Number(style.opacity);const a=lum(over(fg,bg)),b=lum(bg);
        samples.push({text:el.textContent.trim().slice(0,50),ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05),classes:el.className});
      }
      return samples;
    })()`);
    assert.ok(samples.length > 8, `Missing contrast fixture text: ${theme}/${mode} (${samples.map(sample => sample.text).join(", ")})`);
    const failures = samples.filter(sample => sample.ratio < 4.5);
    results.push({theme,mode,min:Math.min(...samples.map(x=>x.ratio)).toFixed(2),failures});
  }
  console.log(JSON.stringify(results));
  await evaluate(`(() => { auditRoot.unmount(); document.getElementById('audit-contrast').remove(); })()`);
  assert.deepEqual(results.flatMap(x=>x.failures.map(f=>({...f,theme:x.theme,mode:x.mode}))), [], 'Card text must meet 4.5:1');
  console.log('PASS approval, tool calls and diff contrast: all six theme/mode combinations');
}
