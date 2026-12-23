import { defineConfig } from "vite";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
const cache=new Map<string,Buffer>();
export default defineConfig({
  resolve:{alias:{"@":fileURLToPath(new URL("../../src",import.meta.url))}},
  server:{host:"127.0.0.1",port:5197,strictPort:true},
  build:{rolldownOptions:{input:fileURLToPath(new URL("./harness.html",import.meta.url))}},
  plugins:[{name:"local-only-authorized-vendor-assets",configureServer(server){
    server.middlewares.use("/charting_library",(req,res)=>{
      const path=(req.url||"").split("?")[0];
      if(req.method!=="GET"||!/^\/[A-Za-z0-9._/-]+$/.test(path)||path.includes("..")){res.statusCode=403;res.end();return;}
      const send=(buf:Buffer)=>{
        res.setHeader("Content-Type",path.endsWith(".js")?"application/javascript":path.endsWith(".css")?"text/css":path.endsWith(".html")?"text/html":path.endsWith(".woff2")?"font/woff2":"application/octet-stream");res.end(buf);
      };
      const hit=cache.get(path);if(hit){send(hit);return;}
      execFile("curl",["-fsS","--max-time","25","--proto","=https","https://forgechart.ir/charting_library"+path],{encoding:"buffer",maxBuffer:24*1024*1024},(err,buf)=>{
        if(err){res.statusCode=502;res.end("Public vendor asset unavailable");return;}
        if(cache.size<300)cache.set(path,buf);send(buf);
      });
    });
  }}],
});
