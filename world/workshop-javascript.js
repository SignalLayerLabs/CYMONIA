export const WORKSHOP_SOURCE_LIMIT=1024;
const SENSORS=new Set(['hydration','calories','sleepPressure','health','rain','temperature','deviceCondition']);
const OPERATORS=new Set(['<','<=','>','>=','===','!==']);
const OPTIONS=new Set(['resourceType','signal','optional','attempts']);
const MAX_STEPS=6;
const MAX_STATEMENTS=18;
const MAX_DEPTH=3;

function reject(reason){
  throw new Error(`workshop_${reason}`);
}

// Parse only the supported JavaScript grammar, without invoking the host evaluator.
export function compileWorkshopJavaScript(source){
  if(typeof source!=='string'||!source.length||source.length>WORKSHOP_SOURCE_LIMIT)reject('source_size');
  const tokenizer=/\s*("(?:[a-zA-Z0-9_]+)"|===|!==|<=|>=|\b(?:if|else|world|read|act|true|false)\b|[a-zA-Z_][a-zA-Z_0-9]*|-?(?:0|[1-9]\d*)(?:\.\d+)?|[{}().,;:<>])/y;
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

  let cursor=0,statementCount=0;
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
    if(!/^-?\d/.test(token)||!Number.isFinite(value)||Math.abs(value)>1000)reject('number_invalid');
    return value;
  }
  function action(){
    take('world');take('.');take('act');take('(');
    const type=text();
    take(',');
    const selector=text(),step={type,selector};
    if(peek()===','){
      take(',');take('{');
      while(peek()!=='}'){
        const option=take();
        if(!OPTIONS.has(option)||Object.hasOwn(step,option))reject('option_invalid');
        take(':');
        if(option==='optional'){
          const value=take();
          if(value!=='true'&&value!=='false')reject('option_invalid');
          step.optional=value==='true';
        }else if(option==='attempts')step.attempts=number();
        else step[option]=text();
        if(peek()!==',')break;
        take(',');
      }
      take('}');
    }
    take(')');take(';');
    return {step};
  }
  function branch(depth){
    take('if');take('(');take('world');take('.');take('read');take('(');
    const sensor=text();
    if(!SENSORS.has(sensor))reject('sensor_invalid');
    take(')');
    const operator=take();
    if(!OPERATORS.has(operator))reject('operator_invalid');
    const threshold=number();
    take(')');take('{');
    const yes=block(depth+1);
    take('}');
    let no=[];
    if(peek()==='else'){
      take('else');take('{');
      no=block(depth+1);
      take('}');
    }
    return {sensor,operator,threshold,yes,no};
  }
  function block(depth){
    if(depth>MAX_DEPTH)reject('complexity');
    const statements=[];
    while(peek()!==undefined&&peek()!=='}'){
      if(++statementCount>MAX_STATEMENTS)reject('complexity');
      statements.push(peek()==='if'?branch(depth):action());
    }
    return statements;
  }

  const statements=block(0);
  if(cursor!==tokens.length)reject('syntax');
  return statements;
}

// Visit every possible path at installation so invalid operations in a dormant branch fail too.
export function workshopPaths(statements,paths=[[]]){
  for(const statement of statements){
    if(statement.step){
      paths=paths.map(path=>[...path,statement.step]);
      if(paths.some(path=>path.length>MAX_STEPS))reject('step_limit');
    }else{
      paths=[...workshopPaths(statement.yes,paths),...workshopPaths(statement.no,paths)];
      if(paths.length>64)reject('complexity');
    }
  }
  return paths;
}

function matches(value,operator,threshold){
  switch(operator){
    case '<': return value<threshold;
    case '<=': return value<=threshold;
    case '>': return value>threshold;
    case '>=': return value>=threshold;
    case '===': return value===threshold;
    case '!==': return value!==threshold;
  }
}

export function workshopInstructions(statements,read,steps=[]){
  for(const statement of statements){
    if(statement.step)steps.push(statement.step);
    else workshopInstructions(matches(read(statement.sensor),statement.operator,statement.threshold)?statement.yes:statement.no,read,steps);
  }
  return steps;
}
