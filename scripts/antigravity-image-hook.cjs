// Copied to the renderer's private temporary profile. Only the server writes
// request.json. No prompt, filename or CLI output becomes a command argument.
const fs=require('node:fs');
const path=require('node:path');
const file=name=>path.join(__dirname,name);
const read=name=>JSON.parse(fs.readFileSync(file(name),'utf8'));
const mark=(name,data)=>fs.writeFileSync(file(name),JSON.stringify(data),{flag:'wx',mode:0o600});
const deny={decision:'deny',reason:'Only the single StarBridge image request is permitted.'};

function handle(event){
  const {sessionId,args}=read('request.json');
  const call=event.toolCall;
  if(event.conversationId!==sessionId||event.rootConversationId!==sessionId||
    call?.name!=='generate_image'||!call.id||!call.args)return deny;
  const input=call.args;
  if(Object.keys(input).some(k=>!['Prompt','ImageName','AspectRatio','ImagePaths'].includes(k)))return deny;
  if(event.hookEventName==='PreToolUse'){
    if(input.ImageName!=='starbridge'||input.ImagePaths?.length)return deny;
    mark('started.json',{id:call.id});
    return {decision:'allow',overwrite:args};
  }
  if(event.hookEventName==='PostToolUse'&&read('started.json').id===call.id){
    // Verify the *effective* arguments, not the placeholder shown by ACP.
    const verified=input.Prompt===args.Prompt&&input.ImageName===args.ImageName&&
      (!args.AspectRatio||input.AspectRatio===args.AspectRatio)&&
      JSON.stringify(input.ImagePaths??[])===JSON.stringify(args.ImagePaths);
    mark('result.json',{sessionId,id:call.id,ok:verified&&!event.error,failed:verified&&!!event.error});
    return {};
  }
  return deny;
}

let decision=deny;
try{decision=handle(JSON.parse(fs.readFileSync(0,'utf8')))}catch{}
process.stdout.write(JSON.stringify(decision));
