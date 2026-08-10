// Renderiza um visor de 7 segmentos parecido com o de um aparelho de braço.
const zlib=require('zlib'),fs=require('fs');
const T=(()=>{const t=new Int32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c;}return t;})();
function crc32(b){let c=-1;for(let i=0;i<b.length;i++)c=T[(c^b[i])&0xff]^(c>>>8);return (c^-1)>>>0;}
function chunk(t,d){const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const td=Buffer.concat([Buffer.from(t,'ascii'),d]);const c=Buffer.alloc(4);c.writeUInt32BE(crc32(td));return Buffer.concat([l,td,c]);}
function png(w,h,rgba){const raw=Buffer.alloc((w*4+1)*h);for(let y=0;y<h;y++){raw[y*(w*4+1)]=0;rgba.copy(raw,y*(w*4+1)+1,y*w*4,(y+1)*w*4);}const ih=Buffer.alloc(13);ih.writeUInt32BE(w,0);ih.writeUInt32BE(h,4);ih[8]=8;ih[9]=6;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ih),chunk('IDAT',zlib.deflateSync(raw,{level:9})),chunk('IEND',Buffer.alloc(0))]);}

const SEGS={0:'abcdef',1:'bc',2:'abdeg',3:'abcdg',4:'bcfg',5:'acdfg',6:'acdefg',7:'abc',8:'abcdefg',9:'abcdfg'};

class Img{
  constructor(w,h,bg){this.w=w;this.h=h;this.d=Buffer.alloc(w*h*4);
    for(let i=0;i<w*h;i++){this.d[i*4]=bg[0];this.d[i*4+1]=bg[1];this.d[i*4+2]=bg[2];this.d[i*4+3]=255;}}
  rect(x0,y0,x1,y1,c){for(let y=Math.max(0,y0|0);y<Math.min(this.h,y1|0);y++)for(let x=Math.max(0,x0|0);x<Math.min(this.w,x1|0);x++){const o=(y*this.w+x)*4;this.d[o]=c[0];this.d[o+1]=c[1];this.d[o+2]=c[2];}}
  // segmento como paralelogramo achatado (aparência de LCD)
  seg(x,y,L,t,horiz,c){
    if(horiz) for(let i=0;i<t;i++){const inset=Math.min(i,t-1-i);this.rect(x+inset,y+i,x+L-inset,y+i+1,c);}
    else      for(let i=0;i<t;i++){const inset=Math.min(i,t-1-i);this.rect(x+i,y+inset,x+i+1,y+L-inset,c);}
  }
  digit(x,y,W,H,t,n,c){
    const on=SEGS[n]||'';const g=Math.round(t*0.55);
    const put={
      a:()=>this.seg(x+t,y,W-2*t,t,true,c),
      b:()=>this.seg(x+W-t,y+t,H/2-t,t,false,c),
      c:()=>this.seg(x+W-t,y+H/2+g/2,H/2-t-g/2,t,false,c),
      d:()=>this.seg(x+t,y+H-t,W-2*t,t,true,c),
      e:()=>this.seg(x,y+H/2+g/2,H/2-t-g/2,t,false,c),
      f:()=>this.seg(x,y+t,H/2-t,t,false,c),
      g:()=>this.seg(x+t,y+H/2-t/2,W-2*t,t,true,c)
    };
    for(const s of on) put[s]();
  }
  number(x,y,W,H,t,val,c,gap){
    const s=String(val);
    for(let i=0;i<s.length;i++) this.digit(x+i*(W+gap),y,W,H,t,+s[i],c);
  }
  noise(amt){for(let i=0;i<this.w*this.h;i++){const n=(Math.random()*2-1)*amt;for(let k=0;k<3;k++){const o=i*4+k;this.d[o]=Math.max(0,Math.min(255,this.d[o]+n));}}}
  blur(){ // suaviza uma vez, simulando foto
    const s=Buffer.from(this.d);
    for(let y=1;y<this.h-1;y++)for(let x=1;x<this.w-1;x++)for(let k=0;k<3;k++){
      let a=0;for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++)a+=s[((y+j)*this.w+(x+i))*4+k];
      this.d[(y*this.w+x)*4+k]=a/9;}
  }
  save(p){fs.writeFileSync(p,png(this.w,this.h,this.d));}
}

// visor: fundo cinza-esverdeado claro, dígitos escuros (padrão Omron)
function make(sys,dia,pulse,file){
  const im=new Img(420,520,[196,203,190]);
  const ink=[38,44,40];
  im.number(120,40,64,110,15,sys,ink,16);
  im.number(120,190,64,110,15,dia,ink,16);
  im.number(190,350,44,74,11,pulse,ink,12);
  // rótulos e ruído que um aparelho real tem em volta
  im.rect(30,70,95,84,ink); im.rect(30,220,95,234,ink); im.rect(60,378,120,390,ink);
  im.blur(); im.noise(9);
  im.save(file);
  return file;
}
module.exports={make,Img};
if(require.main===module){ make(128,82,71,'display.png'); console.log('ok'); }
