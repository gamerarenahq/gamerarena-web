'use client'

import { useEffect, useState } from 'react';
import { supabase } from '../../supabaseClient';
import { Plus, Minus, Package, X, Trash2, Monitor, Edit3, AlertCircle, BarChart3, Building2, Lock, Users } from 'lucide-react';

function getTodayString() {
  const d = new Date();
  const options = { timeZone: 'Asia/Kolkata', year: 'numeric' as const, month: '2-digit' as const, day: '2-digit' as const };
  return new Intl.DateTimeFormat('en-CA', options).format(d);
}

export default function InventoryManager() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [password, setPassword] = useState('');

  const [inventory, setInventory] = useState<any[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [activeCategory, setActiveCategory] = useState('');
  
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState('');
  const [isAddingNewCategory, setIsAddingNewCategory] = useState(false);
  const [newCostPrice, setNewCostPrice] = useState('');
  const [newSellingPrice, setNewSellingPrice] = useState('');
  const [newStockLevel, setNewStockLevel] = useState<number | string>('');
  
  // 🟢 NEW MEMBERSHIP STATES
  const [newExpDate, setNewExpDate] = useState('');
  const [newPlan, setNewPlan] = useState('Monthly');
  const [renewId, setRenewId] = useState<any>(null);
  const [renewVals, setRenewVals] = useState<any>({});
  const [newPayMethod, setNewPayMethod] = useState('UPI');

  const [todaySessions, setTodaySessions] = useState<any[]>([]);
  const [editingSession, setEditingSession] = useState<any>(null);

  useEffect(() => {
    if (isAuthenticated) {
      fetchInventoryAndStats();
    }
  }, [isAuthenticated]);

  async function fetchInventoryAndStats() {
    const { data: invData } = await supabase.from('inventory').select('*').order('item_name', { ascending: true });
    if (invData) {
      setInventory(invData);
      let uniqueCats = Array.from(new Set(invData.map(item => item.category))) as string[];
      
      // 🟢 FORCE SYSTEM-SPECIFIC MEMBERSHIP CATEGORIES TO EXIST
      const requiredCats = ['Membership - PS5', 'Membership - PC', 'Membership - Racing Sim'];
      requiredCats.forEach(c => {
         if (!uniqueCats.includes(c)) uniqueCats.push(c);
      });
      
      setCategories(uniqueCats);
      if (uniqueCats.length > 0) {
        if (!activeCategory) setActiveCategory(uniqueCats[0]);
        if (!newCategory) setNewCategory(uniqueCats[0]);
      }
    }

    const today = new Date().toLocaleDateString('en-CA');
    const { data: salesData } = await supabase.from('sales').select('*').eq('date', today).order('id', { ascending: false });
    if (salesData) setTodaySessions(salesData);
  }

  const handleLogin = async (e: any) => {
    e.preventDefault();
    try {
      const msgBuffer = new TextEncoder().encode(password);
      const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
      
      if (hashHex === 'a36aef5a11c4073fbe60314fc9df530a9d5f986533594d1f5190742ff9e0e408') {
        setIsAuthenticated(true);
      } else {
        alert('Incorrect Password');
      }
    } catch (err) {
      console.error("Auth Error");
    }
  };

  const handleUpdateItem = async (id: number, field: string, value: any) => {
    let val = value;
    if (field === 'cost_price' || field === 'selling_price' || field === 'stock_level') {
        val = value === '' ? 0 : Number(value);
    }
    setInventory(inventory.map(item => item.id === id ? { ...item, [field]: val } : item));
    await supabase.from('inventory').update({ [field]: val }).eq('id', id);

    if (field === 'category') {
        const { data: invData } = await supabase.from('inventory').select('category');
        if (invData) {
            let uniqueCats = Array.from(new Set(invData.map(item => item.category))) as string[];
            const requiredCats = ['Membership - PS5', 'Membership - PC', 'Membership - Racing Sim'];
            requiredCats.forEach(c => { if (!uniqueCats.includes(c)) uniqueCats.push(c); });
            setCategories(uniqueCats);
        }
    }
  };

  const handleStockAdjust = async (id: number, increment: number, currentStock: number) => {
    const newStock = Math.max(0, (Number(currentStock) || 0) + increment);
    setInventory(inventory.map(item => item.id === id ? { ...item, stock_level: newStock } : item));
    await supabase.from('inventory').update({ stock_level: newStock }).eq('id', id);
  };

  const handleDeleteItem = async (id: number) => {
    if (window.confirm("Are you sure you want to permanently delete this item?")) {
      setInventory(inventory.filter(item => item.id !== id));
      await supabase.from('inventory').delete().eq('id', id);
      
      let remainingCats = Array.from(new Set(inventory.filter(i => i.id !== id).map(item => item.category))) as string[];
      const requiredCats = ['Membership - PS5', 'Membership - PC', 'Membership - Racing Sim'];
      requiredCats.forEach(c => { if (!remainingCats.includes(c)) remainingCats.push(c); });
      
      setCategories(remainingCats);
      if (!remainingCats.includes(activeCategory) && remainingCats.length > 0) {
          setActiveCategory(remainingCats[0]);
      }
    }
  };

  // 🟢 MASSIVE UPGRADE: ONE-CLICK MEMBERSHIP CREATION & FINANCIAL LOGGING
  // ---------- membership helpers: plan-based warnings and renewal ----------
  const WARN_DAYS: Record<string, number> = { Weekly: 2, Monthly: 7, Quarterly: 5 };
  const dayNum = (d: string) => { const [y, m, dd] = String(d).slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, dd) / 86400000; };
  const daysLeft = (d: any): number | null => (d ? Math.round(dayNum(d) - dayNum(getTodayString())) : null);
  const statusOf = (item: any) => {
    const d = daysLeft(item.expires_on);
    if (d === null) return { label: 'No end date', cls: 'text-gray-500' };
    const w = WARN_DAYS[item.plan_type || 'Monthly'] ?? 7;
    if (d < 0) return { label: `Expired ${-d} day${-d === 1 ? '' : 's'} ago`, cls: 'text-red-400' };
    if (d <= w) return { label: `${d} day${d === 1 ? '' : 's'} left`, cls: 'text-amber-400' };
    return { label: `${d} days left`, cls: 'text-emerald-400' };
  };
  const addPlan = (start: string, plan: string): string => {
    const [y, m, dd] = String(start).slice(0, 10).split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, dd));
    if (plan === 'Weekly') t.setUTCDate(t.getUTCDate() + 7);
    else if (plan === 'Quarterly') t.setUTCMonth(t.getUTCMonth() + 3);
    else t.setUTCMonth(t.getUTCMonth() + 1);
    return t.toISOString().slice(0, 10);
  };
  const openRenew = (item: any) => {
    const left = daysLeft(item.expires_on);
    const start = left !== null && left >= 0 ? String(item.expires_on).slice(0, 10) : getTodayString();
    setRenewId(item.id);
    setRenewVals({ hours: '', amount: '', gift: false, method: 'Cash', date: addPlan(start, item.plan_type || 'Monthly') });
  };
  const saveRenew = async (item: any) => {
    const hrs = Number(renewVals.hours) || 0;
    if (hrs <= 0) { alert('Please enter the hours.'); return; }
    if (!renewVals.date) { alert('Please pick the new end date.'); return; }
    const amt = renewVals.gift ? 0 : (Number(renewVals.amount) || 0);
    const cleanName = String(item.item_name).split('|')[0].trim();
    const upd: any = { stock_level: Number(item.stock_level || 0) + hrs, expires_on: renewVals.date, item_name: `${cleanName} | Exp: ${renewVals.date}` };
    const r1: any = await supabase.from('inventory').update(upd).eq('id', item.id);
    if (r1 && r1.error) { alert('Not saved: ' + r1.error.message); return; }
    if (amt > 0) {
      const sys = String(item.category).replace('Membership - ', '');
      const r2: any = await supabase.from('cafe_orders').insert([{ date: getTodayString(), items: `[Retail] ${sys} Membership: ${cleanName} (renewed, ${hrs} hrs)`, total_revenue: amt, total_cost: 0, profit: amt, method: renewVals.method }]);
      if (r2 && r2.error) alert('Renewed, but the income was not recorded: ' + r2.error.message);
    }
    setRenewId(null); fetchInventoryAndStats();
  };

  const handleAddItem = async (e: any) => {
    e.preventDefault();
    
    const isMemCat = newCategory.startsWith('Membership - ');
    const finalName = isMemCat ? `${newName} | Exp: ${newExpDate}` : newName;
    const finalCost = isMemCat ? 0 : Number(newCostPrice);

    const { data, error } = await supabase.from('inventory').insert([{
      item_name: finalName, category: newCategory, cost_price: finalCost,
      expires_on: isMemCat ? newExpDate : null, plan_type: isMemCat ? newPlan : null,
      selling_price: Number(newSellingPrice), stock_level: newStockLevel !== '' ? Number(newStockLevel) : null,
      min_stock_alert: isMemCat ? 0 : 5
    }]).select();

    if (!error && data) {
      
      // 🟢 AUTO-LOG INCOME FOR MEMBERSHIPS
      if (isMemCat) {
          const sysType = newCategory.replace('Membership - ', '');
          await supabase.from('cafe_orders').insert([{
              date: getTodayString(),
              items: `[Retail] ${sysType} Membership: ${newName}`,
              total_revenue: Number(newSellingPrice),
              total_cost: 0,
              profit: Number(newSellingPrice),
              method: newPayMethod
          }]);
      }

      setInventory([...inventory, data[0]]);
      setNewName(''); setNewCostPrice(''); setNewSellingPrice(''); setNewStockLevel(''); setNewExpDate('');
      
      let updatedCategories = categories;
      if (!categories.includes(newCategory)) {
        updatedCategories = [...categories, newCategory];
        setCategories(updatedCategories);
      }
      setIsAddingNewCategory(false); setNewCategory(updatedCategories[0]);
    }
  };

  const handleSaveSessionEdit = async (e: any) => {
    e.preventDefault();
    const { error } = await supabase.from('sales').update({
      customer: editingSession.customer, system: editingSession.system, status: editingSession.status,
      method: editingSession.method, duration: Number(editingSession.duration), total: Number(editingSession.total), fnb_total: Number(editingSession.fnb_total)
    }).eq('id', editingSession.id);
    if (!error) { setEditingSession(null); fetchInventoryAndStats(); }
  };

  const handleDeleteSession = async (id: number) => {
    if (window.confirm("WARNING: This permanently deletes this session. Continue?")) {
      await supabase.from('sales').delete().eq('id', id); fetchInventoryAndStats();
    }
  };

  if (!isAuthenticated) {
    return (
      <div className="flex h-screen w-screen bg-[#05070A] text-white items-center justify-center p-4">
        <form onSubmit={handleLogin} 
              className="bg-[#121824] p-6 sm:p-8 rounded-3xl border border-[#1E293B] shadow-2xl w-full max-w-sm text-center">
            <div className="flex justify-center mb-6"><Lock size={40} className="text-[#00D0FF]"/></div>
            <h2 className="text-xl sm:text-2xl font-black mb-6">Inventory Access</h2>
            <input type="password" placeholder="Enter Floor PIN" className="w-full bg-[#0B0E14] p-4 text-center rounded-xl border border-[#2D3748] focus:border-[#00D0FF] outline-none font-bold tracking-widest mb-4" value={password} onChange={e => setPassword(e.target.value)} />
            <button type="submit" className="w-full bg-[#00D0FF] text-black py-4 rounded-xl font-black hover:bg-white transition-all">Unlock Inventory</button>
        </form>
      </div>
    );
  }

  const isMembershipView = activeCategory.startsWith('Membership - ');
  const isMemCatInput = newCategory.startsWith('Membership - ');

  return (
    <div className="flex flex-col md:flex-row h-screen w-screen bg-[#05070A] text-white font-sans overflow-hidden">
      
      {/* SIDEBARS */}
      <div className="hidden md:flex w-16 bg-[#0B0E14] border-r border-[#1E293B] flex-col items-center py-4 shrink-0 z-10 gap-4">
        <a href="/" className="p-3 bg-[#1A2235] text-gray-400 hover:text-[#00D0FF] hover:border-[#00D0FF] border border-[#2D3748] rounded-xl transition-all shadow-sm" title="Live Floor"><Monitor size={20} /></a>
        <div className="p-3 bg-[#00D0FF]/20 text-[#00D0FF] border border-[#00D0FF] rounded-xl transition-all shadow-[0_0_15px_rgba(0,208,255,0.2)]" title="Inventory"><Package size={20} /></div>
        <a href="/vault" className="p-3 bg-[#1A2235] text-gray-400 hover:text-orange-500 hover:border-orange-500 border border-[#2D3748] rounded-xl transition-all shadow-sm" title="Master Vault"><BarChart3 size={20} /></a>
        <a href="/vault/ledger" className="p-3 bg-[#1A2235] text-gray-400 hover:text-emerald-500 hover:border-emerald-500 border border-[#2D3748] rounded-xl transition-all shadow-sm" title="Finance"><Building2 size={20} /></a>
      </div>

      <div className="md:hidden fixed bottom-0 left-0 right-0 h-16 bg-[#0B0E14] border-t border-[#1E293B] flex items-center justify-around z-40 px-2 shadow-2xl">
        <a href="/" className="p-2.5 bg-[#1A2235] text-gray-400 hover:text-[#00D0FF] rounded-xl border border-[#2D3748]" title="Live Floor"><Monitor size={20} /></a>
        <div className="p-2.5 bg-[#00D0FF]/20 text-[#00D0FF] border border-[#00D0FF] rounded-xl transition-all" title="Inventory"><Package size={20} /></div>
        <a href="/vault" className="p-2.5 bg-[#1A2235] text-gray-400 hover:text-orange-500 rounded-xl border border-[#2D3748]" title="Master Vault"><BarChart3 size={20} /></a>
        <a href="/vault/ledger" className="p-2.5 bg-[#1A2235] text-gray-400 hover:text-emerald-500 rounded-xl border border-[#2D3748]" title="Finance"><Building2 size={20} /></a>
      </div>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6 pb-24 md:pb-6 custom-scrollbar">
        <div className="max-w-6xl mx-auto space-y-8 sm:space-y-10"> 
          
          <section className="space-y-4 sm:space-y-6">
            <div className="flex justify-between items-center bg-[#121824] p-4 sm:p-6 rounded-2xl border border-[#1E293B]">
              <div>
                <h1 className="text-2xl sm:text-3xl font-black tracking-tighter flex items-center gap-3"><Package className="text-[#00D0FF]" /> Inventory & CRM</h1>
                <p className="text-gray-400 text-xs sm:text-sm mt-1">Manage cafe stock and dynamic system-restricted memberships.</p>
              </div>
            </div>

            {/* 🟢 DYNAMIC GRID FORM */}
            <form onSubmit={handleAddItem} className="bg-[#121824] p-4 sm:p-6 rounded-2xl border border-[#1E293B] grid grid-cols-1 sm:grid-cols-2 md:grid-cols-12 gap-4 items-end transition-all">
              
              <div className={`sm:col-span-2 ${isMemCatInput ? 'md:col-span-2' : 'md:col-span-3'}`}>
                <label className="text-[10px] text-gray-500 font-bold uppercase ml-1">{isMemCatInput ? 'Gamer Name' : 'Item Name'}</label>
                <input required placeholder={isMemCatInput ? "e.g., Gladwin" : "e.g., Red Bull"} className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] focus:border-[#00D0FF] outline-none" value={newName} onChange={e => setNewName(e.target.value)} />
              </div>
              
              <div className={`sm:col-span-1 ${isMemCatInput ? 'md:col-span-2' : 'md:col-span-3'}`}>
                <label className="text-[10px] text-gray-500 font-bold uppercase ml-1">Category</label>
                {!isAddingNewCategory ? (
                  <select required className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] focus:border-[#00D0FF] outline-none appearance-none" value={newCategory} onChange={e => { if(e.target.value === '__NEW__') setIsAddingNewCategory(true); else setNewCategory(e.target.value); }}>
                    <option value="" disabled>Select Category</option>
                    {categories.map(cat => <option key={cat} value={cat}>{cat}</option>)}
                    <option value="__NEW__" className="text-[#00D0FF] font-bold">+ Create New F&B</option>
                  </select>
                ) : (
                  <div className="flex items-center mt-1 bg-[#0B0E14] rounded-xl border border-[#2D3748] focus-within:border-[#00D0FF]">
                    <input required autoFocus placeholder="New Category" className="w-full bg-transparent p-3 text-sm outline-none" value={newCategory} onChange={e => setNewCategory(e.target.value)} />
                    <button type="button" onClick={() => setIsAddingNewCategory(false)} className="pr-3 text-gray-500 hover:text-red-500"><X size={16} /></button>
                  </div>
                )}
              </div>

              {!isMemCatInput && (
                <div className="sm:col-span-1 md:col-span-2">
                  <label className="text-[10px] text-gray-500 font-bold uppercase ml-1">Cost (₹)</label>
                  <input required type="number" placeholder="0" className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] focus:border-[#00D0FF] outline-none" value={newCostPrice} onChange={e => setNewCostPrice(e.target.value)} />
                </div>
              )}

              {isMemCatInput && (
                <div className="sm:col-span-1 md:col-span-2">
                  <label className="text-[10px] text-purple-400 font-bold uppercase ml-1">Plan</label>
                  <select value={newPlan} onChange={e => setNewPlan(e.target.value)} className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] outline-none text-purple-300">
                    <option>Weekly</option><option>Monthly</option><option>Quarterly</option>
                  </select>
                </div>
              )}
              {isMemCatInput && (
                <div className="sm:col-span-1 md:col-span-2">
                  <label className="text-[10px] text-purple-400 font-bold uppercase ml-1">Expiration Date</label>
                  <input required type="date" className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] focus:border-purple-400 outline-none text-purple-300 [color-scheme:dark]" value={newExpDate} onChange={e => setNewExpDate(e.target.value)} />
                </div>
              )}

              <div className={`sm:col-span-1 ${isMemCatInput ? 'md:col-span-2' : 'md:col-span-1'}`}>
                <label className="text-[10px] text-gray-500 font-bold uppercase ml-1">{isMemCatInput ? 'Upfront Paid (₹)' : 'Selling (₹)'}</label>
                <input required type="number" placeholder="0" className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] focus:border-[#00D0FF] outline-none" value={newSellingPrice} onChange={e => setNewSellingPrice(e.target.value)} />
              </div>

              <div className="sm:col-span-1 md:col-span-1">
                <label className="text-[10px] text-gray-500 font-bold uppercase ml-1">{isMemCatInput ? 'Hours Given' : 'Stock Qty'}</label>
                <input type="number" step="any" placeholder="Optional" className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] focus:border-[#00D0FF] outline-none" value={newStockLevel} onChange={e => setNewStockLevel(e.target.value)} />
              </div>

              {isMemCatInput && (
                <div className="sm:col-span-1 md:col-span-1">
                  <label className="text-[10px] text-emerald-400 font-bold uppercase ml-1">Paid Via</label>
                  <select className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] focus:border-emerald-400 outline-none text-emerald-400 font-bold" value={newPayMethod} onChange={e => setNewPayMethod(e.target.value)}>
                     <option>UPI</option><option>Cash</option>
                  </select>
                </div>
              )}

              <button type="submit" className={`w-full sm:col-span-2 md:col-span-2 ${isMemCatInput ? 'bg-purple-500' : 'bg-[#00D0FF]'} text-black p-3 rounded-xl font-black text-sm flex items-center justify-center gap-2 hover:bg-white transition-all`}>
                 <Plus size={16} /> {isMemCatInput ? 'Sell & Log Income' : 'Add Item'}
              </button>
            </form>

            <div className={`bg-[#121824] rounded-2xl border ${isMembershipView ? 'border-purple-500/50 shadow-[0_0_20px_rgba(168,85,247,0.1)]' : 'border-[#1E293B]'} overflow-hidden flex flex-col h-[500px] transition-all`}>
              <div className="flex gap-2 p-3 sm:p-4 border-b border-[#1E293B] overflow-x-auto bg-[#0B0E14] custom-scrollbar shrink-0">
                {categories.map(cat => {
                  const isCatMem = cat.startsWith('Membership - ');
                  return (
                    <button key={cat} onClick={() => setActiveCategory(cat)} className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all ${activeCategory === cat ? (isCatMem ? 'bg-purple-500 text-white shadow-md' : 'bg-[#00D0FF] text-black') : 'bg-[#1A2235] text-gray-400 hover:text-white border border-[#2D3748]'}`}>
                      {isCatMem && <Users size={12} className="inline mr-1.5 mb-0.5" />}
                      {cat.replace('Membership - ', '')}
                    </button>
                  )
                })}
              </div>
              
              {isMembershipView && (
                 <div className="bg-purple-900/20 text-purple-300 p-3 text-xs font-bold text-center border-b border-purple-500/20">
                    🔒 These memberships are exclusively tied to the {activeCategory.replace('Membership - ', '')} systems. 
                 </div>
              )}

              <div className="overflow-y-auto overflow-x-auto flex-1 p-0 sm:p-4 custom-scrollbar">
                <table className="w-full text-left text-xs sm:text-sm whitespace-nowrap min-w-[800px]">
                  <thead className="text-[10px] uppercase text-gray-500 font-bold sticky top-0 bg-[#121824] z-10 shadow-sm">
                    <tr>
                      <th className="p-3 pl-4 sm:pl-2">{isMembershipView ? 'Gamer · Plan · Time left' : 'Item Name'}</th>
                      <th className="p-3">Category Move</th>
                      <th className="p-3">{isMembershipView ? 'Base Cost' : 'Purchase (Cost)'}</th>
                      <th className="p-3">{isMembershipView ? 'Upfront Paid (₹)' : 'Selling (Menu)'}</th>
                      <th className="p-3 text-right pr-2">{isMembershipView ? 'Hours Remaining' : 'Live Stock'}</th>
                      <th className="p-3 text-right pr-4">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E293B]">
                    {inventory.filter(item => item.category === activeCategory).slice().sort((a: any, b: any) => isMembershipView ? String(a.expires_on || '9999').localeCompare(String(b.expires_on || '9999')) : 0).map(item => (
                      <tr key={item.id} className="hover:bg-[#1A2235]/50 transition-colors group">
                        
                        <td className="p-3 pl-4 sm:pl-2">
                           {isMembershipView ? (
                             <div>
                               <div className="font-bold text-white">{String(item.item_name).split('|')[0].trim()}</div>
                               <div className="flex flex-wrap items-center gap-2 mt-0.5">
                                 <span className={`text-[10px] font-black ${statusOf(item).cls}`}>{statusOf(item).label}</span>
                                 <span className="text-[10px] text-gray-500 font-bold">{item.expires_on ? String(item.expires_on).slice(0, 10) : 'no end date'}</span>
                                 <select value={item.plan_type || 'Monthly'} onChange={(e) => handleUpdateItem(item.id, 'plan_type', e.target.value)} className="bg-transparent text-[10px] text-purple-300 font-bold outline-none"><option>Weekly</option><option>Monthly</option><option>Quarterly</option></select>
                               </div>
                             </div>
                           ) : (
                             <input type="text" value={item.item_name} onChange={(e) => handleUpdateItem(item.id, 'item_name', e.target.value)} className={`bg-transparent w-full outline-none font-bold text-white transition-colors border-b border-transparent ${isMembershipView ? 'focus:border-purple-400 focus:text-purple-400' : 'focus:border-[#00D0FF] focus:text-[#00D0FF]'}`} />
                           )}
                        </td>

                        <td className="p-3">
                           <select value={item.category} onChange={(e) => handleUpdateItem(item.id, 'category', e.target.value)} className="bg-transparent w-full outline-none text-gray-400 focus:text-white appearance-none cursor-pointer hover:text-white">
                              {categories.map(cat => <option key={cat} value={cat} className="bg-[#121824]">{cat}</option>)}
                           </select>
                        </td>

                        <td className="p-3">
                           <div className="flex items-center gap-1">
                              <span className="text-gray-600 font-bold">₹</span>
                              <input type="number" value={item.cost_price} onChange={(e) => handleUpdateItem(item.id, 'cost_price', e.target.value)} className="bg-transparent w-16 outline-none font-bold text-gray-400 focus:text-white" />
                           </div>
                        </td>
                        
                        <td className="p-3">
                           <div className="flex items-center gap-1">
                              <span className={`${isMembershipView ? 'text-purple-500/50' : 'text-[#00D0FF]/50'} font-bold`}>₹</span>
                              <input type="number" value={item.selling_price} onChange={(e) => handleUpdateItem(item.id, 'selling_price', e.target.value)} className={`bg-transparent w-16 outline-none font-bold ${isMembershipView ? 'text-purple-400' : 'text-[#00D0FF]'}`} />
                           </div>
                        </td>

                        <td className="p-3 text-right pr-2">
                          {item.stock_level !== null ? (
                            <div className="flex items-center justify-end gap-1.5 sm:gap-2">
                              <button onClick={() => handleStockAdjust(item.id, isMembershipView ? -0.5 : -1, item.stock_level)} className="p-1 sm:p-1.5 bg-[#1A2235] rounded-lg border border-[#2D3748] hover:bg-white hover:text-black transition-all"><Minus size={12}/></button>
                              
                              <input 
                                 type="number" 
                                 step={isMembershipView ? "0.5" : "1"} 
                                 className={`bg-transparent w-14 text-center outline-none font-black transition-colors border-b border-transparent ${isMembershipView ? 'text-purple-300 focus:border-purple-400' : 'text-white focus:border-[#00D0FF]'}`}
                                 value={item.stock_level} 
                                 onChange={(e) => handleUpdateItem(item.id, 'stock_level', e.target.value)} 
                              />
                              
                              <button onClick={() => handleStockAdjust(item.id, isMembershipView ? 0.5 : 1, item.stock_level)} className="p-1 sm:p-1.5 bg-[#1A2235] rounded-lg border border-[#2D3748] hover:bg-white hover:text-black transition-all"><Plus size={12}/></button>
                            </div>
                          ) : <span className="text-gray-600 text-[10px] sm:text-xs italic">N/A</span>}
                        </td>
                        <td className="p-3 pr-4 text-right whitespace-nowrap">{isMembershipView && (<button onClick={() => openRenew(item)} className="text-[11px] font-black text-purple-300 border border-purple-500/40 px-2.5 py-1 rounded-lg mr-2">Renew</button>)}<button onClick={() => handleDeleteItem(item.id)} className="text-gray-600 hover:text-red-500 p-2 transition-all"><Trash2 size={16}/></button></td>
                      </tr>
                    ))}
                    {inventory.filter(item => item.category === activeCategory).length === 0 && (
                        <tr><td colSpan={6} className="p-8 text-center text-gray-500 italic">No {isMembershipView ? 'memberships' : 'items'} in this category.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          {renewId !== null && (() => {
            const item = inventory.find((x: any) => x.id === renewId);
            if (!item) return null;
            return (
              <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
                <div className="bg-[#121824] border border-purple-500/40 rounded-3xl p-5 sm:p-6 w-full max-w-md space-y-4">
                  <div className="flex justify-between items-center">
                    <h3 className="font-black text-lg">Renew {String(item.item_name).split('|')[0].trim()}</h3>
                    <button onClick={() => setRenewId(null)} className="text-gray-400 hover:text-white font-black">✕</button>
                  </div>
                  <div>
                    <label className="text-[10px] text-purple-400 font-bold uppercase ml-1">Hours to add</label>
                    <input type="number" step="0.5" className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] outline-none font-bold" value={renewVals.hours} onChange={(e: any) => setRenewVals({ ...renewVals, hours: e.target.value })} />
                  </div>
                  <label className="flex items-center gap-2 text-xs font-bold text-gray-300"><input type="checkbox" checked={!!renewVals.gift} onChange={(e: any) => setRenewVals({ ...renewVals, gift: e.target.checked })} /> Gift for a close one (no income)</label>
                  {!renewVals.gift && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-[10px] text-purple-400 font-bold uppercase ml-1">Amount charged (₹)</label>
                        <input type="number" className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] outline-none font-bold" value={renewVals.amount} onChange={(e: any) => setRenewVals({ ...renewVals, amount: e.target.value })} />
                      </div>
                      <div>
                        <label className="text-[10px] text-purple-400 font-bold uppercase ml-1">Paid by</label>
                        <select className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] outline-none" value={renewVals.method} onChange={(e: any) => setRenewVals({ ...renewVals, method: e.target.value })}><option>Cash</option><option>UPI</option></select>
                      </div>
                    </div>
                  )}
                  <div>
                    <label className="text-[10px] text-purple-400 font-bold uppercase ml-1">New end date</label>
                    <input type="date" className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] outline-none [color-scheme:dark]" value={renewVals.date} onChange={(e: any) => setRenewVals({ ...renewVals, date: e.target.value })} />
                    <p className="text-[10px] text-gray-500 font-bold mt-1 ml-1">Suggested from the plan ({item.plan_type || 'Monthly'}). Change it if needed.</p>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={() => saveRenew(item)} className="flex-1 bg-purple-500 text-white py-3 rounded-xl font-black text-sm">Save renewal</button>
                    <button onClick={() => setRenewId(null)} className="px-4 bg-[#1A2235] text-gray-300 rounded-xl text-sm font-black">Cancel</button>
                  </div>
                </div>
              </div>
            );
          })()}

          <section className="space-y-4 sm:space-y-6 pt-6 border-t border-[#1E293B]">
            <div className="flex justify-between items-center">
              <div>
                <h2 className="text-xl sm:text-2xl font-black flex items-center gap-2 sm:gap-3"><Edit3 className="text-orange-500" /> Today's Session Ledger</h2>
                <p className="text-gray-400 text-xs sm:text-sm mt-1">Directly edit or delete any session from today.</p>
              </div>
            </div>

            <div className="bg-[#121824] rounded-2xl border border-[#1E293B] overflow-hidden">
              <div className="overflow-x-auto custom-scrollbar">
                <table className="w-full text-left text-xs sm:text-sm whitespace-nowrap min-w-[800px]">
                  <thead className="text-[10px] uppercase text-gray-500 font-bold bg-[#0B0E14] border-b border-[#1E293B]">
                    <tr>
                      <th className="p-3 sm:p-4">Customer</th><th className="p-3 sm:p-4">System</th><th className="p-3 sm:p-4">Status</th>
                      <th className="p-3 sm:p-4">Time & Dur</th><th className="p-3 sm:p-4">Gaming (₹)</th><th className="p-3 sm:p-4">F&B (₹)</th>
                      <th className="p-3 sm:p-4">Method</th><th className="p-3 sm:p-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E293B]">
                    {todaySessions.length === 0 ? (
                      <tr><td colSpan={8} className="p-6 sm:p-8 text-center text-gray-500 italic">No sessions recorded today.</td></tr>
                    ) : (
                      todaySessions.map(session => (
                        <tr key={session.id} className="hover:bg-[#1A2235]/30 transition-colors">
                          <td className="p-3 sm:p-4 font-bold">{session.customer}</td>
                          <td className="p-3 sm:p-4 text-[#00D0FF] font-bold">{session.system}</td>
                          <td className="p-3 sm:p-4"><span className="px-2 py-1 rounded-md text-[9px] sm:text-[10px] font-bold bg-gray-800 text-white">{session.status}</span></td>
                          <td className="p-3 sm:p-4 text-gray-400">{session.entry_time} ({session.duration}h)</td>
                          <td className="p-3 sm:p-4 font-bold">₹{session.total}</td>
                          <td className="p-3 sm:p-4 text-gray-400">₹{session.fnb_total || 0}</td>
                          <td className="p-3 sm:p-4 text-gray-400">{session.method}</td>
                          <td className="p-3 sm:p-4 text-right">
                            <div className="flex items-center justify-end gap-2">
                              <button onClick={() => setEditingSession({...session})} className="p-1.5 sm:p-2 bg-[#1A2235] text-gray-400 hover:text-[#00D0FF] border border-[#2D3748] rounded-lg transition-all"><Edit3 size={14}/></button>
                              <button onClick={() => handleDeleteSession(session.id)} className="p-1.5 sm:p-2 bg-[#1A2235] text-gray-400 hover:text-red-500 border border-[#2D3748] rounded-lg transition-all"><Trash2 size={14}/></button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

        </div>
      </div>

      {editingSession && (
        <div className="fixed inset-0 bg-black/90 backdrop-blur-md flex items-center justify-center z-50 p-2 sm:p-4">
          <form onSubmit={handleSaveSessionEdit} className="bg-[#121824] p-4 sm:p-6 rounded-3xl w-full max-w-lg max-h-[90vh] overflow-y-auto custom-scrollbar border border-orange-500/50 shadow-2xl relative">
            <div className="flex justify-between items-center mb-4 sm:mb-6 border-b border-[#1E293B] pb-3 sm:pb-4">
              <div><h2 className="text-lg sm:text-xl font-black text-white flex items-center gap-2">Master Override <AlertCircle className="text-orange-500" size={16}/></h2></div>
              <button type="button" onClick={() => setEditingSession(null)} className="p-2 bg-[#0B0E14] rounded-full hover:bg-red-500/20 hover:text-red-500 transition-colors"><X size={16}/></button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
              <div><label className="text-[10px] text-gray-500 font-bold uppercase ml-1">Customer</label><input required className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] focus:border-orange-500 outline-none" value={editingSession.customer} onChange={e => setEditingSession({...editingSession, customer: e.target.value})} /></div>
              <div><label className="text-[10px] text-gray-500 font-bold uppercase ml-1">System</label><input required className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] focus:border-orange-500 outline-none" value={editingSession.system} onChange={e => setEditingSession({...editingSession, system: e.target.value})} /></div>
              <div><label className="text-[10px] text-gray-500 font-bold uppercase ml-1">Status</label><select required className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] focus:border-orange-500 outline-none" value={editingSession.status} onChange={e => setEditingSession({...editingSession, status: e.target.value})}><option>Active</option><option>Hold</option><option>Reserved</option><option>Completed</option></select></div>
              <div><label className="text-[10px] text-gray-500 font-bold uppercase ml-1">Method</label><input required className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] focus:border-orange-500 outline-none" value={editingSession.method} onChange={e => setEditingSession({...editingSession, method: e.target.value})} /></div>
              <div><label className="text-[10px] text-gray-500 font-bold uppercase ml-1">Duration (Hrs)</label><input required type="number" step="0.5" className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] focus:border-orange-500 outline-none" value={editingSession.duration} onChange={e => setEditingSession({...editingSession, duration: e.target.value})} /></div>
              <div><label className="text-[10px] text-gray-500 font-bold uppercase ml-1">Game Total (₹)</label><input required type="number" className="w-full bg-[#0B0E14] mt-1 p-3 text-sm rounded-xl border border-[#2D3748] focus:border-orange-500 outline-none font-bold" value={editingSession.total} onChange={e => setEditingSession({...editingSession, total: e.target.value})} /></div>
            </div>

            <button type="submit" className="w-full bg-orange-500 text-white mt-4 sm:mt-6 p-3.5 sm:p-4 rounded-xl font-black text-sm hover:bg-orange-600 transition-all shadow-[0_0_15px_rgba(249,115,22,0.3)]">Force Save Changes</button>
          </form>
        </div>
      )}

    </div>
  );
}
