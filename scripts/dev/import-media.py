#!/usr/bin/env python3
"""Stage author-owned artwork from an extracted cloud folder. No network or world DB writes.
pip install Pillow
python scripts/dev/import-media.py "D:/Aeriya" [--root .]
"""
import argparse, hashlib, json, re
from pathlib import Path
from PIL import Image, ImageOps

EXT={".png",".jpg",".jpeg",".webp",".gif",".tiff",".tif",".bmp"}
Image.MAX_IMAGE_PIXELS=100_000_000
SHARDS={"срединные земли":"middle-lands","палящий осколок":"scorching-shard","теневой осколок":"shadow-shard","middle lands":"middle-lands","scorching shard":"scorching-shard","shadow shard":"shadow-shard"}
REGIONS={"пепельная степь":"ash-steppe","лес черного шепота":"black-whisper-forest","ледяной предел":"icy-limit","выжженные пустоши":"burning-wastes","соляные пустыни":"salt-deserts","огненные каньоны":"fire-canyons","подземный предел":"underground"}
KINDS=[("battle-map",r"\b(?:боев\w* карт\w*|батлмап\w*|battle ?maps?)\b"),("region-map",r"\b(?:карт\w* мира|карт\w* регион\w*|world maps?|region maps?)\b"),("token",r"\b(?:токен\w*|tokens?)\b"),("portrait",r"\b(?:портрет\w*|portraits?)\b"),("map",r"\b(?:карта|карты|maps?)\b"),("city-scene",r"\b(?:города|поселения|локации|cities|locations|scenes)\b")]
def norm(s):
    return re.sub(r"[^a-zа-я0-9]+"," ",s.casefold().replace("ё","е")).strip()
def contains(haystack,needle):
    return " "+needle+" " in " "+haystack+" "
def infer(p):
    full=norm(str(p))
    shard=next((v for k,v in SHARDS.items() if contains(full,k)),"all")
    region=next((v for k,v in REGIONS.items() if contains(full,k)),"common")
    kind=next((k for k,rx in KINDS if re.search(rx,full)),"illustration")
    name=re.sub(r"^(?:боевая карта|карта региона|карта|токен|портрет|battle[ _-]?map|map|token|portrait)[ _-]+","",p.stem,flags=re.I).replace("_"," ").strip()
    if not name:name=p.stem
    return shard,region,kind,name
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source",type=Path,help="Extracted, locally downloaded cloud folder")
    parser.add_argument("--root",type=Path,default=Path(__file__).resolve().parents[2])
    args=parser.parse_args()
    src=args.source.resolve(strict=True)
    root=args.root.resolve(strict=True)
    if not src.is_dir():parser.error("Extract the ZIP to a folder first")
    out=root/"assets"/"imported"; out.mkdir(parents=True,exist_ok=True)
    if src==root or root in src.parents or src in root.parents:
        parser.error("Use a donor folder outside the repository")
    records=[];other=[];errors=[];seen={}
    for p in sorted(src.rglob("*"),key=lambda x:str(x).casefold()):
        if not p.is_file() or p.is_symlink():continue
        rel=p.relative_to(src)
        if p.suffix.lower() not in EXT:
            other.append({"source":rel.as_posix(),"extension":p.suffix.lower(),"status":"review-required"})
            continue
        try:
            if p.stat().st_size>100*1024**2:raise ValueError("Image exceeds 100 MiB limit")
            raw=p.read_bytes()
            digest=hashlib.sha256(raw).hexdigest()
            shard,region,kind,name=infer(rel)
            if digest not in seen:
                dst=out/shard/region/kind/(digest[:24]+".webp")
                dst.parent.mkdir(parents=True,exist_ok=True)
                with Image.open(p) as original:
                    im=ImageOps.exif_transpose(original)
                    im.load()
                    if im.width*im.height>Image.MAX_IMAGE_PIXELS:raise ValueError("Image exceeds pixel limit")
                    im=im.convert("RGBA" if "A" in im.getbands() or "transparency" in im.info else "RGB")
                    im.save(dst,"WEBP",quality=92,method=4)
                    seen[digest]=(dst,im.width,im.height)
            dst,w,h=seen[digest]
            records.append({"id":digest[:24],"name":name,"shard":shard,"region":region,"kind":kind,
                "path":dst.relative_to(root).as_posix(),"width":w,"height":h,"source":rel.as_posix(),
                "sha256":digest,"status":"review-required","approved":False})
        except Exception as e:errors.append({"source":rel.as_posix(),"error":str(e)})
    manifest={"schema":2,"note":"All candidates require explicit approval. Do not publish unreviewed external content.",
        "images":records,"otherFiles":other,"errors":errors}
    target=root/"assets"/"manifests"/"imported-media.json"
    target.write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps({"imageReferences":len(records),"uniqueImages":len(seen),"otherFiles":len(other),"errors":len(errors)},ensure_ascii=False))
    print(target)
if __name__=="__main__":main()
