import {test} from "node:test";
import assert from "node:assert/strict";
import {EVENT_ATTACHMENT_MAX_BYTES,EVENT_ATTACHMENT_PROXY_MAX_BYTES,validateEventAttachment} from "../lib/event-component-attachment-policy.mjs";
import {uploadEventComponentDocument} from "../components/events/EventComponentDocumentUpload.mjs";

test("10 MiB document limit and supported MIME combinations",()=>{
  const meta=validateEventAttachment({fileName:"Station.pdf",mime:"application/pdf",size:EVENT_ATTACHMENT_MAX_BYTES});
  assert.equal(meta.size,10485760);
  assert.equal(validateEventAttachment({fileName:"Station.pdf",mime:"",size:1}).type,"application/pdf");
  for(const input of [
    {fileName:"Station.pdf",mime:"text/html",size:1},
    {fileName:"Station.html",mime:"text/html",size:1},
    {fileName:"Station.pdf",size:0},
    {fileName:"Station.pdf",size:EVENT_ATTACHMENT_MAX_BYTES+1},
  ])assert.throws(()=>validateEventAttachment(input));
});
test("small attachments retain existing compatibility path",async()=>{
  const file=new File(["%PDF-1.4"],"Guide.pdf",{type:"application/pdf"});
  let calls=0;
  const result=await uploadEventComponentDocument(file,{
    post:async input=>{calls++;assert.equal(input.action,"upload-file");assert.equal(input.size,file.size);assert.match(input.dataUrl,/^data:/);return {file:{url:"https://storage.example/guide.pdf",size:file.size}}},
    readDataUrl:async()=> "data:application/pdf;base64,JVBERg==",
    fetchStorage:()=>assert.fail("small file should not use direct upload"),
  });
  assert.equal(calls,1);assert.equal(result.file.size,file.size);
});
test("exact 10MiB stays outside Vercel body and is verified before returning",async()=>{
  const file=new File([new Uint8Array(EVENT_ATTACHMENT_MAX_BYTES)],"Guide.pdf",{type:"application/pdf"});
  const calls=[];let binarySent=false;
  const result=await uploadEventComponentDocument(file,{
    post:async input=>{calls.push(input.action);assert(Buffer.byteLength(JSON.stringify(input))<4096);
      if(input.action==="prepare-file-upload"){assert.equal(input.size,10485760);return {uploadRef:"signed.ref",upload:{method:"PUT",signedUrl:"https://storage.example/upload?token=abc",headers:{"Content-Type":"application/pdf","x-upsert":"false"}}}}
      assert(binarySent);assert.equal(input.uploadRef,"signed.ref");return {file:{url:"https://storage.example/guide.pdf",size:file.size}};},
    readDataUrl:()=>assert.fail("large file cannot be base64 encoded"),
    fetchStorage:async(url,options)=>{assert.equal(options.body,file);assert.equal(options.method,"PUT");assert.equal(options.credentials,"omit");binarySent=true;return {ok:true}},
  });
  assert.deepEqual(calls,["prepare-file-upload","complete-file-upload"]);assert.equal(result.file.size,file.size);
});
test("oversized files and failed uploads never create an attachment",async()=>{
  const large=new File([new Uint8Array(EVENT_ATTACHMENT_MAX_BYTES+1)],"TooBig.pdf",{type:"application/pdf"});
  await assert.rejects(uploadEventComponentDocument(large,{post:()=>assert.fail("size must be checked before network")}),/10 MB/);
  const file=new File([new Uint8Array(EVENT_ATTACHMENT_PROXY_MAX_BYTES+1)],"Guide.pdf",{type:"application/pdf"});let calls=0;
  await assert.rejects(uploadEventComponentDocument(file,{post:async()=>{calls++;return {uploadRef:"signed.ref",upload:{method:"PUT",signedUrl:"https://storage.example/upload"}}},fetchStorage:async()=>({ok:false,status:413})}),/Storage rejected/);
  assert.equal(calls,1);
});
