import { unzipFabrication } from '../../src/importers/gerber.ts';
import { xml } from '../../src/importers/eagle-brd.ts';

const descendants = (node, tag) => {
  const out=[], pending=[node];
  while(pending.length){const n=pending.pop();if(n.tag===tag)out.push(n);for(let i=n.children.length-1;i>=0;i--)pending.push(n.children[i]);}
  return out;
};
const content = node => (node.text??'')+node.children.map(content).join('');

/** Read only XML members through the bounded, CRC-checked fabrication ZIP reader. */
export async function readXlsx(data) {
  const bytes = new Uint8Array(data), files=await unzipFabrication({name:'bom.xlsx',data:bytes.slice().buffer},n=>/^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$/.test(n),true);
  const stringsFile=files.find(f=>f.name==='xl/sharedStrings.xml');
  const strings=stringsFile?descendants(xml(new TextDecoder().decode(stringsFile.data)),'si').map(content):[];
  return files.filter(f=>f.name.startsWith('xl/worksheets/')).map(file=>({
    name:file.name, rows:descendants(xml(new TextDecoder().decode(file.data)),'row').map(row=>{
      const cells=[];
      for(const cell of row.children.filter(c=>c.tag==='c')) {
        const col=cell.a.r?.match(/^[A-Z]+/)?.[0];if(!col)throw Error('Invalid XLSX cell reference');
        let index=0;for(const c of col)index=index*26+c.charCodeAt(0)-64;
        if(index>16384)throw Error('XLSX column limit exceeded');
        const value=descendants(cell,'v')[0];
        cells[index-1]=cell.a.t==='s'?strings[Number(content(value??{children:[]}))]??'':cell.a.t==='inlineStr'?content(descendants(cell,'is')[0]??{children:[]}):value?content(value):'';
      }
      return cells;
    })
  }));
}

export function bomDesignators(sheets) {
  const result=new Map();
  for(const {rows} of sheets) {
    const header=rows.findIndex(r=>r.some(v=>/^(?:Designators?|Designator\(s\)|(?:Part )?Reference(?:s| Designators?)?|Ref\.? Des\.?|位号|标号)$/i.test(v.trim())));
    if(header<0)continue;
    const h=rows[header], refs=h.findIndex(v=>/Designator|Reference|Ref\.? Des|位号|标号/i.test(v)),value=h.findIndex(v=>/^(?:Value|Comment|Part|Part Name|名称|参数|物料名称)$/i.test(v.trim())),description=h.findIndex(v=>/^Description$/i.test(v.trim()));
    for(const row of rows.slice(header+1)) {
      const ids=(row[refs]??'').split(/[,;\s，]+/).filter(Boolean);
      for(const ref of ids)if(/^[A-Z]+\d+$/.test(ref)) {
        if(result.has(ref)){
          if((row[value]??'') && row[value]!==result.get(ref).value)throw Error(`Conflicting BOM value for ${ref}`);
          continue;
        }
        result.set(ref,{value:row[value]??'',description:row[description]??'',cells:row});
      }
    }
  }
  if(!result.size)throw Error('No BOM designator column found');
  return result;
}
