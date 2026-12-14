const {chromium}=require('playwright');
(async()=>{const b=await chromium.launch();const p=await b.newPage({viewport:{width:1920,height:1080}});
await p.goto('file://'+__dirname+'/index.html');await p.evaluate(()=>window.ready);
const [a,z]=process.argv.slice(2).map(Number);
for(let i=a;i<z;i++){await p.evaluate(t=>window.frame(t),i/24);await p.screenshot({path:`frames/${String(i).padStart(4,'0')}.jpg`,type:'jpeg',quality:90});}
await b.close()})();
