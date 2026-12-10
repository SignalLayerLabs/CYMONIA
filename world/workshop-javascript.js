export const WORKSHOP_SOURCE_LIMIT=3072;
const SENSORS=new Set(['hydration','calories','sleepPressure','health','rain','temperature','deviceCondition','heldMaterialKg']);
const OPTIONS=new Set(['resourceType','signal','optional','attempts','quantity','form','operations']);
const PRECEDENCE=new Map([
  ['||',1],['&&',2],['===',3],['!==',3],['<',4],['<=',4],['>',4],['>=',4],
  ['+',5],['-',5],['*',6],['/',6],['%',6],
]);
const RESERVED=new Set(['world','const','let','if','else','for','while','true','false','return','new','function','class','var','break','continue','null','undefined','this']);
const MAX_STEPS=12;
const MAX_STATEMENTS=36;
const MAX_DEPTH=4;
const MAX_LOOP_ITERATIONS=8;

function reject(reason){
  throw new Error(`workshop_${reason}`);
}

// Only the world API below is callable. The host JavaScript evaluator is never invoked.
export function compileWorkshopJavaScript(source){
  if(typeof source!=='string'||!source.length||source.length>WORKSHOP_SOURCE_LIMIT)reject('source_size');
  const tokenizer=/\s*("(?:[a-zA-Z0-9_]+)"|===|!==|<=|>=|\|\||&&|\+\+|[a-zA-Z_][a-zA-Z_0-9]*|(?:0|[1-9]\d*)(?:\.\d+)?|[{}\[\]().,;:<>+*%!=\/\-])/y;
  const tokens=[];
  let end=0;
  while(end<source.length){
    const match=tokenizer.exec(source);
    if(!match){
      if(source.slice(end).trim())reject('syntax');
      break;
    }
    tokens.push(match[1]);
    end=tokenizer.lastIndex;
  }

  let cursor=0,statementCount=0,nextSlot=0;
  const peek=()=>tokens[cursor];
  function take(expected){
    const token=tokens[cursor++];
    if(token===undefined||(expected!==undefined&&token!==expected))reject('syntax');
    return token;
  }
  function text(){
    const token=take();
    if(!token.startsWith('"'))reject('string_required');
    return token.slice(1,-1);
  }
  function number(){
    const token=take(),value=Number(token);
    if(!/^\d/.test(token)||!Number.isFinite(value)||value>1_000_000)reject('number_invalid');
    return value;
  }
  function identifier(){
    const token=take();
    if(!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(token)||RESERVED.has(token))reject('variable_invalid');
    return token;
  }
  function literal(depth=0){
    if(depth>4)reject('complexity');
    const token=peek();
    if(token?.startsWith('"'))return text();
    if(token==='true'||token==='false')return take()==='true';
    if(token==='-'){take('-');return -number();}
    if(token==='['){
      take('[');
      const values=[];
      while(peek()!==']'){
        values.push(literal(depth+1));
        if(peek()!==',')break;
        take(',');
      }
      take(']');
      return values;
    }
    if(token==='{'){
      take('{');
      const fields=Object.create(null);
      while(peek()!=='}'){
        const key=identifier();
        if(Object.hasOwn(fields,key))reject('option_invalid');
        take(':');
        fields[key]=literal(depth+1);
        if(peek()!==',')break;
        take(',');
      }
      take('}');
      return fields;
    }
    return number();
  }
  function value(scope,depth){
    if(depth>16)reject('complexity');
    const token=peek();
    if(token==='!'||token==='-')return {operator:take(),unary:value(scope,depth+1)};
    if(token==='('){
      take('(');
      const node=expression(scope,1,depth+1);
      take(')');
      return node;
    }
    if(token==='world'){
      take('world');take('.');take('read');take('(');
      const sensor=text();
      if(!SENSORS.has(sensor))reject('sensor_invalid');
      take(')');
      return {sensor};
    }
    if(token==='true'||token==='false'||/^\d/.test(token||''))return {value:literal()};
    const name=identifier(),binding=scope.get(name);
    if(!binding)reject('variable_unknown');
    return {slot:binding.slot};
  }
  function expression(scope,minimum=1,depth=0){
    let left=value(scope,depth);
    for(let priority=PRECEDENCE.get(peek());priority>=minimum;priority=PRECEDENCE.get(peek())){
      const operator=take(),right=expression(scope,priority+1,depth+1);
      left={operator,left,right};
    }
    return left;
  }
  function action(scope){
    take('world');take('.');take('act');take('(');
    const type=text();
    take(',');
    const selector=text(),step={type,selector};
    let quantity;
    if(peek()===','){
      take(',');take('{');
      const seen=new Set();
      while(peek()!=='}'){
        const option=take();
        if(!OPTIONS.has(option)||seen.has(option))reject('option_invalid');
        seen.add(option);
        take(':');
        if(option==='quantity')quantity=expression(scope);
        else step[option]=literal();
        if(peek()!==',')break;
        take(',');
      }
      take('}');
    }
    take(')');take(';');
    return {step,...(quantity?{quantity}:{})};
  }
  function body(scope,depth){
    take('{');
    const statements=block(new Map(scope),depth+1);
    take('}');
    return statements;
  }
  function branch(scope,depth){
    take('if');take('(');
    const condition=expression(scope);
    take(')');
    const yes=body(scope,depth);
    let no=[];
    if(peek()==='else'){take('else');no=body(scope,depth);}
    return {condition,yes,no};
  }
  function loop(scope,depth){
    take('for');take('(');take('let');
    const name=identifier(),slot=nextSlot++;
    take('=');take('0');take(';');take(name);take('<');
    const count=number();
    if(!Number.isInteger(count)||count<1||count>MAX_LOOP_ITERATIONS)reject('loop_limit');
    take(';');take(name);take('++');take(')');
    const loopScope=new Map(scope).set(name,{slot,mutable:false});
    return {count,slot,body:body(loopScope,depth)};
  }
  function assignment(scope,declared){
    if(peek()==='let'||peek()==='const'){
      const mutable=take()==='let',name=identifier();
      if(declared.has(name))reject('variable_duplicate');
      take('=');
      const initial=expression(scope),slot=nextSlot++;
      take(';');
      scope.set(name,{slot,mutable});
      declared.add(name);
      return {slot,assignment:initial};
    }
    const name=identifier(),binding=scope.get(name);
    if(!binding?.mutable)reject('variable_immutable');
    take('=');
    const update=expression(scope);
    take(';');
    return {slot:binding.slot,assignment:update};
  }
  function block(scope,depth){
    if(depth>MAX_DEPTH)reject('complexity');
    const statements=[],declared=new Set();
    while(peek()!==undefined&&peek()!=='}'){
      if(++statementCount>MAX_STATEMENTS)reject('complexity');
      switch(peek()){
        case 'if': statements.push(branch(scope,depth));break;
        case 'for': statements.push(loop(scope,depth));break;
        case 'world': statements.push(action(scope));break;
        default: statements.push(assignment(scope,declared));
      }
    }
    return statements;
  }

  const statements=block(new Map(),0);
  if(cursor!==tokens.length)reject('syntax');
  return statements;
}

// Expanded paths are bounded before execution, including commands in dormant branches.
export function workshopPaths(statements,paths=[[]],budget={remaining:256}){
  for(const statement of statements){
    if(--budget.remaining<0)reject('complexity');
    if(statement.step){
      const step=statement.quantity?{...statement.step,quantity:1}:statement.step;
      paths=paths.map(path=>[...path,step]);
      if(paths.some(path=>path.length>MAX_STEPS))reject('step_limit');
    }else if(statement.yes){
      paths=[...workshopPaths(statement.yes,paths,budget),...workshopPaths(statement.no,paths,budget)];
      if(paths.length>64)reject('complexity');
    }else if(statement.body){
      for(let i=0;i<statement.count;i++)paths=workshopPaths(statement.body,paths,budget);
    }
  }
  return paths;
}

function evaluate(node,read,slots){
  if(Object.hasOwn(node,'value'))return node.value;
  if(node.sensor)return read(node.sensor);
  if(node.slot!==undefined)return slots[node.slot];
  if(node.unary){
    const value=evaluate(node.unary,read,slots);
    return node.operator==='!'?!value:-value;
  }
  const left=evaluate(node.left,read,slots);
  if(node.operator==='&&')return left&&evaluate(node.right,read,slots);
  if(node.operator==='||')return left||evaluate(node.right,read,slots);
  const right=evaluate(node.right,read,slots);
  switch(node.operator){
    case '<': return left<right;
    case '<=': return left<=right;
    case '>': return left>right;
    case '>=': return left>=right;
    case '===': return left===right;
    case '!==': return left!==right;
    case '+': return left+right;
    case '-': return left-right;
    case '*': return left*right;
    case '/': return left/right;
    case '%': return left%right;
  }
}

export function workshopInstructions(statements,read,steps=[],slots=[]){
  for(const statement of statements){
    if(statement.step){
      if(statement.quantity){
        const quantity=evaluate(statement.quantity,read,slots);
        if(typeof quantity!=='number'||!Number.isFinite(quantity)||quantity<=0)reject('quantity_invalid');
        steps.push({...statement.step,quantity:Math.min(quantity,20)});
      }else steps.push(statement.step);
    }else if(statement.yes){
      workshopInstructions(evaluate(statement.condition,read,slots)?statement.yes:statement.no,read,steps,slots);
    }else if(statement.body){
      for(let i=0;i<statement.count;i++){
        slots[statement.slot]=i;
        workshopInstructions(statement.body,read,steps,slots);
      }
    }else slots[statement.slot]=evaluate(statement.assignment,read,slots);
  }
  return steps;
}
