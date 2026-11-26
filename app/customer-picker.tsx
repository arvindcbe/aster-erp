'use client';
import {useEffect, useRef, useState, type FormEvent} from 'react';
import './customer.css';
import {createPortal} from 'react-dom';
import {Plus, X} from 'lucide-react';
import {matches, normalize, sections, type Customer, type CustomerField} from '../lib/customers';

export type SaveCustomer = (details:Record<string,string>)=>Promise<string>;
const choices = {'Debit / Credit':['Debit','Credit'], 'Maintain Type':['Bill Wise','On Account']};
function Field({name,initial}:{name:CustomerField; initial:string}) {
  const required = name==='Ledger Name' || name==='Group Name';
  const numeric = ['Opening Balance','Due Days','Credit Limit'].includes(name);
  const type = numeric ? 'number' : name==='Email Address' ? 'email' : ['Mobile No','Phone No'].includes(name) ? 'tel' : 'text';
  return <label>{name}{required && ' *'}
    {name==='Address' || name==='Remarks' ? <textarea name={name} maxLength={2000}/> :
     name==='Debit / Credit' || name==='Maintain Type' ? <select name={name}>{choices[name].map(v=><option key={v}>{v}</option>)}</select> :
     <input name={name} type={type} required={required} maxLength={200} min={numeric?0:undefined}
       step={numeric?(name==='Due Days'?1:'.01'):undefined}
       defaultValue={name==='Ledger Name'?initial:name==='Group Name'?'Sundry Debtors':numeric?'0':''}/>}
  </label>;
}

function CustomerDialog({initial,customers,save,close,select}:{initial:string;customers:Customer[];save:SaveCustomer;close:()=>void;select:(c:Customer)=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  const [name,setName]=useState(initial), [dirty,setDirty]=useState(false), [saving,setSaving]=useState(false), [error,setError]=useState('');
  useEffect(()=>{const dialog=ref.current!; dialog.showModal(); dialog.querySelector<HTMLInputElement>('input')?.focus(); return ()=>dialog.close();},[]);
  function cancel(){if(!saving && (!dirty || window.confirm('Discard the customer details you entered?'))) close();}
  const similar=name.trim()?customers.filter(c=>matches(c,name)).slice(0,4):[];
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault(); e.stopPropagation(); if(saving) return;
    const details=Object.fromEntries(new FormData(e.currentTarget)) as Record<string,string>;
    setSaving(true); setError('');
    try {const id=await save(details);select({id,'Ledger Name':details['Ledger Name'].trim(),'Group Name':details['Group Name']});}
    catch(err){setError(err instanceof Error?err.message:'Unable to save customer.');setSaving(false);}
  }
  return createPortal(<dialog className="customer-dialog" ref={ref} aria-labelledby="customer-title"
    onCancel={e=>{e.preventDefault();cancel();}}>
    <form onSubmit={submit} onChange={e=>{setDirty(true);const el=e.target;if(el instanceof HTMLInputElement && el.name==='Ledger Name')setName(el.value);}}>
      <header><h2 id="customer-title">New customer</h2><button className="icon-button" type="button" aria-label="Close customer form" onClick={cancel} disabled={saving}><X/></button></header>
      <fieldset disabled={saving}>
        <div className="form-grid">{sections['Customer details'].map(key=><Field key={key} name={key} initial={initial}/>)}</div>
        {similar.length>0 && <div className="customer-suggestions"><strong>Existing customers with similar details</strong>
          {similar.map(c=><button type="button" key={c.id} className="text-button" onClick={()=>{if(!dirty || window.confirm('Use the existing customer and discard these edits?'))select(c);}}>Use {c['Ledger Name']}</button>)}</div>}
        {Object.entries(sections).slice(1).map(([section,keys])=><details key={section}><summary>{section}</summary><div className="form-grid">{keys.map(key=><Field key={key} name={key} initial=""/>)}</div></details>)}
      </fieldset>
      <footer>{error&&<p role="alert">{error}</p>}<button type="button" disabled={saving} className="secondary" onClick={cancel}>Cancel</button>
        <button type="submit" className="primary" disabled={saving || customers.some(c=>normalize(c['Ledger Name'])===normalize(name))}>{saving?'Saving…':'Save & select customer'}</button></footer>
    </form>
  </dialog>,document.body);
}

export function CustomerPicker({customers,save,onSelect}:{customers:Customer[];save:SaveCustomer;onSelect?:(c:Customer)=>void}) {
  const [query,setQuery]=useState(''), [selected,setSelected]=useState(''), [open,setOpen]=useState(false), [dialog,setDialog]=useState(false), [index,setIndex]=useState(-1);
  const input=useRef<HTMLInputElement>(null);
  const results=customers.filter(c=>matches(c,query)).slice(0,20);
  function choose(c:Customer){onSelect?.(c);setQuery(c['Ledger Name']);setSelected(c.id);setOpen(false);setDialog(false);input.current?.setCustomValidity('');requestAnimationFrame(()=>input.current?.form?.querySelector<HTMLInputElement>('[name=reference]')?.focus());}
  function create(){setOpen(false);setDialog(true);}
  useEffect(()=>{input.current?.setCustomValidity(selected?'':'Search and select a customer or create a new customer.');},[selected,query]);
  return <div className="customer-picker" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setOpen(false);}}>
    <div className="customer-label"><label htmlFor="customer-search">Customer</label><button type="button" className="text-button" onClick={create}><Plus size={15}/> New customer</button></div>
    <input ref={input} id="customer-search" role="combobox" aria-autocomplete="list" aria-controls="customer-results" aria-expanded={open}
      aria-activedescendant={open && index>=0?'customer-option-'+index:undefined} autoComplete="off" placeholder="Search customers" required value={query}
      onFocus={()=>{setOpen(true);setIndex(-1);}} onChange={e=>{setQuery(e.target.value);setSelected('');setIndex(-1);setOpen(true);}}
      onKeyDown={e=>{if(e.key==='Escape'){setOpen(false);return;}
        if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();setOpen(true);setIndex(i=>Math.min(Math.max(0,i+(e.key==='ArrowDown'?1:-1)),Math.max(results.length-1,0)));}
        if(e.key==='Enter' && open){e.preventDefault();if(results.length)choose(results[Math.max(0,index)]);else create();}
      }}/>
    <input type="hidden" name="customerId" value={selected}/>
    {open && <div className="customer-menu"><div role="listbox" id="customer-results" aria-label="Customers">
      {results.map((c,i)=><button type="button" key={c.id} role="option" id={'customer-option-'+i} aria-selected={index===i} onClick={()=>choose(c)}>{c['Ledger Name']}</button>)}</div>
      {!results.length && <button type="button" onClick={create}>Create customer “{query}”</button>}</div>}
    {dialog && <CustomerDialog initial={selected?'':query} customers={customers} save={save} close={()=>{setDialog(false);input.current?.focus();}} select={choose}/>}
  </div>;
}
