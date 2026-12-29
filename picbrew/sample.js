// Draws the sample picture: a cup of coffee by a window. Nothing here is a photo.
import { canvas } from './draw.js';

export function sample() {
 const c=canvas(1600, 1200),x=c.getContext('2d'),R=(f,...a)=>{x.fillStyle=f;x.fillRect(...a)},E=(f,X,Y,a,b,r=0,p=0,q=7)=>{x.fillStyle=f;x.beginPath();x.ellipse(X,Y,a,b,r,p,q);x.fill()},S=(f,d)=>{x.fillStyle=f;x.fill(new Path2D(d))};
 R('#7b4a2c',0,0,1600,1200);for(let i=0;i<9;i++)R(i%2?'#74452a':'#80502f',i*180,0,180,820);
 const g=x.createLinearGradient(0,70,0,640);g.addColorStop(0,'#5fa8c4');g.addColorStop(.6,'#f7d9a8');g.addColorStop(1,'#f3b27a');R('#3b2416',120,50,900,630);R(g,150,80,840,570);
 E('#fff3d1',760,330,74,74);S('#7ba08a','M150 500 Q330 330 520 480 T990 400V650H150Z');S('#47705c','M150 570 Q380 450 610 560 T990 520V650H150Z');E('#fff8',330,190,110,28);E('#fff8',400,170,80,30);
 R('#3b2416',560,80,20,570);R('#3b2416',150,350,840,16);R('#54331f',90,665,960,34);
 R('#3b2416',1130,250,400,18);R('#3b2416',1130,480,400,18);[['#c4553b',1160,120],['#e2b35c',1240,96],['#3f6d74',1310,140],['#e9dcc7',1390,110]].forEach(([f,X,h])=>R(f,X,250-h,58,h));
 S('#e9dcc7','M1190 380h110l-14 100h-82Z');S('#3f7a55','M1245 390C1160 360 1150 300 1180 280 1220 300 1240 340 1245 390ZM1245 390C1330 360 1345 300 1310 275 1270 300 1250 340 1245 390ZM1245 390C1215 320 1230 270 1247 250 1270 280 1270 330 1245 390Z');E('#c87941',1430,440,44,40);R('#c87941',1424,390,12,20);
 R('#d9a066',0,790,1600,410);R('#c58a52',0,790,1600,16);[880,980,1100].forEach(y=>R('#cf955b',0,y,1600,6));
 E('#a86d3b',700,1075,330,62);E('#fffaf3',690,1050,310,62);E('#e9dccb',690,1044,240,42);
 S('#fffaf3','M470 760H910C910 930 850 1050 760 1060H620C530 1050 470 930 470 760Z');S('#eadccb','M800 760H910C910 930 850 1050 760 1060H720C780 1000 800 900 800 760Z');
 x.lineWidth=36;x.strokeStyle='#fffaf3';x.beginPath();x.ellipse(925,870,78,74,0,-1.5,1.9);x.stroke();E('#fffaf3',690,760,220,62);E('#8a4e28',690,762,198,50);S('#f7e3c6','M690 800C600 775 590 738 640 732 670 730 688 744 690 752 692 744 712 730 742 732 792 738 780 775 690 800Z');
 x.lineWidth=16;x.lineCap='round';x.strokeStyle='#fff7';for(const X of[610,690,770]){x.beginPath();x.moveTo(X,690);x.bezierCurveTo(X-60,630,X+60,580,X,500);x.stroke()}
 E('#a86d3b',290,1085,190,36);S('#c9782f','M120 1060C130 960 220 900 300 905 390 910 450 970 455 1050 420 1030 380 1030 350 1062 300 1030 250 1035 220 1070 190 1050 150 1050 120 1060Z');x.lineWidth=12;x.strokeStyle='#8f4f1c';for(const d of['M215 935Q240 985 222 1045','M300 912Q318 975 300 1035','M378 938Q380 985 358 1040'])x.stroke(new Path2D(d));
 x.save();x.translate(1270,985);x.rotate(-.09);R('#0002',-186,-118,390,260);R('#fffdf8',-195,-130,390,260);R('#c87941',-195,-130,390,44);x.fillStyle='#fdf6f0';x.font="800 28px 'Inter Tight',Arial";x.fillText('Table 7',-172,-98);x.fillStyle='#2c1a0e';x.font="700 40px 'Inter Tight',Arial";x.fillText('Order for A. Mehra',-172,-24,340);x.font="400 34px 'Inter Tight',Arial";x.fillText('Card ending 0000',-172,32);x.fillText('2 lattes, 1 croissant',-172,86);x.restore();return c
}
