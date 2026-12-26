import {cpSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),".."),dist=path.join(root,"dist");
const base=process.argv[2]||"/";
if(!/^\/(?:[A-Za-z0-9_-]+\/)*$/.test(base))throw Error("Invalid base path");
rmSync(dist,{recursive:true,force:true});
cpSync(path.join(root,"public"),dist,{recursive:true});
rmSync(path.join(dist,"admin"),{recursive:true,force:true});
for(const name of ["index.html","register/index.html"]){
 const file=path.join(dist,name);
 writeFileSync(file,readFileSync(file,"utf8").replace('<base href="/">','<base href="'+base+'">'));
}
console.log("Static site built in dist at "+base);
