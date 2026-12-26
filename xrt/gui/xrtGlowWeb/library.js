import {readQook} from './qook.js';
import {readLink,template,shareButton} from './links.js';

const $=id=>document.getElementById(id);
const configURL=new URL('./webglow.json',import.meta.url);
const xml=name=>/\.xml$/i.test(name);
const encodePath=path=>path.split('/').map(encodeURIComponent).join('/');

// A catalog can describe unopened projects. Once a file is read, the
// browser's actual result takes precedence, even for a stale catalog.
export function compatibility(scene) {
    if(scene.layout) return scene.sourcePaths?'paths':'layout';
    if(scene.parts) return 'mounted';
    return scene.figureErrors?'idealized':'trace';
}

const statuses=new Map([
    ['trace',['🟢','Ray tracing']],
    ['idealized',['🟡','Figure errors omitted']],
    ['paths',['🟡','Source paths']],
    ['mounted',['🟢','Interactive stages']],
    ['layout',['🔵','Layout only']],
    ['unknown',['⚪','Unchecked']],
    ['error',['🔴','Load failed']]
]);
const customPicker=CSS.supports('appearance','base-select');

function mark(option,status,reason) {
    if(!statuses.has(status)) status='unknown';
    const [dot,label]=statuses.get(status);
    option.dataset.compatibility=status;
    option.dataset.status=label;
    option.title=option.value+' · '+label+(reason?' · '+reason:'');
    option.setAttribute('aria-label',option.title);
    // Native platform menus cannot style an individual glyph in an option.
    if(!customPicker) option.label=dot+' '+option.value+' · '+label;
}

async function request(url,signal) {
    const result=await fetch(url,{signal,credentials:'omit',cache:'no-cache'});
    if(!result.ok) throw Error('HTTP '+result.status+' loading '+url);
    return result;
}

function remote(path,url) {
    return {path,read:async signal=>(await request(url,signal)).text()};
}

function entries(name,files) {
    if(!files.length) throw Error('No XML files found in this location.');
    const seen=new Set();
    for(const {path} of files) {
        if(seen.has(path)) throw Error('Duplicate template path '+path);
        seen.add(path);
    }
    return {name,files:files.sort((a,b)=>a.path.localeCompare(b.path,undefined,{numeric:true}))};
}

function catalog(data,url) {
    if(!Array.isArray(data.templates)) throw Error('Expected a catalog with a templates array.');
    const files=data.templates.map(item=>{
        const path=typeof item==='string'?item:item?.path;
        if(typeof path!=='string' || !xml(path) || path.startsWith('/') || path.includes('\\') ||
            path.split('/').includes('..')) throw Error('Expected relative XML paths in the catalog.');
        return {...remote(path,new URL(encodePath(path),url)),hint:data.compatibility?.[path]};
    });
    return entries(data.name||url.hostname,files);
}

async function github(url,signal) {
    const [owner,repo,mode,revision,...parts]=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if(!owner || !repo || mode && !['tree','blob'].includes(mode))
        throw Error('Use a public GitHub repository, folder or XML file URL.');
    const ref=revision||'HEAD';
    const prefix=parts.length?parts.join('/')+'/':'';
    const raw='https://raw.githubusercontent.com/'+owner+'/'+repo+'/'+encodeURIComponent(ref)+'/';
    if(mode==='blob') {
        const file=new URL(encodePath(parts.join('/')),raw);
        if(xml(file.pathname)) return entries(repo,[remote(parts.at(-1),file)]);
        if(/\.json$/i.test(file.pathname)) return catalog(await (await request(file,signal)).json(),file);
        throw Error('Expected a GitHub XML or catalog link.');
    }
    const api='https://api.github.com/repos/'+owner+'/'+repo+'/git/trees/'+encodeURIComponent(ref)+'?recursive=1';
    const data=await (await request(api,signal)).json();
    if(data.truncated) throw Error('GitHub truncated this tree. Use a catalog URL.');
    const index=prefix+'catalog.json';
    if(data.tree.some(item=>item.type==='blob' && item.path===index)) {
        const file=new URL(encodePath(index),raw);
        return catalog(await (await request(file,signal)).json(),file);
    }
    const files=data.tree.filter(item=>item.type==='blob' && xml(item.path) && item.path.startsWith(prefix))
        .map(item=>remote(item.path.slice(prefix.length),raw+encodePath(item.path)));
    return entries(owner+'/'+repo+' · '+ref,files);
}

// An ordinary HTTP server can advertise a catalog or expose a directory
// listing. Only follow links to descendants of that directory on this host.
async function listing(root,signal) {
    const pending=[root], visited=new Set([root.href]), files=new Map();
    for(const folder of pending) {
        const response=await request(folder,signal);
        const template=document.createElement('template');
        template.innerHTML=await response.text();
        for(const link of template.content.querySelectorAll('a[href]')) {
            const url=new URL(link.getAttribute('href'),folder);
            if(url.origin!==root.origin || !url.pathname.startsWith(folder.pathname) ||
                url.search || url.hash || visited.has(url.href)) continue;
            visited.add(url.href);
            if(xml(url.pathname)) {
                const path=decodeURIComponent(url.pathname.slice(root.pathname.length));
                files.set(path,remote(path,url));
            } else if(url.pathname.endsWith('/')) {
                if(pending.length>=100) throw Error('Large directory tree. Please provide a catalog.json.');
                pending.push(url);
            }
        }
    }
    if(!files.size) throw Error('No XML directory listing. Supply catalog.json or a direct XML URL.');
    return entries(root.pathname.split('/').at(-2)||root.hostname,[...files.values()]);
}

export async function scanURL(value,signal) {
    const url=new URL(value,document.baseURI);
    if(!['https:','http:'].includes(url.protocol) || url.username || url.password ||
        /^[\\/]{2}|^[a-z]:[\\/]/i.test(value)) throw Error('Enter an HTTP or HTTPS URL.');
    if(url.hostname==='github.com') return github(url,signal);
    if(url.hostname==='raw.githubusercontent.com' && !/\.(xml|json)$/i.test(url.pathname)) {
        const [owner,repo,...rest]=url.pathname.split('/').filter(Boolean);
        if(rest[0]==='refs' && ['heads','tags'].includes(rest[1])) rest.splice(0,2);
        return github(new URL('https://github.com/'+owner+'/'+repo+'/tree/'+rest.join('/')),signal);
    }
    if(xml(url.pathname)) return entries(url.hostname,[remote(decodeURIComponent(url.pathname.split('/').at(-1)),url)]);
    if(/\.json$/i.test(url.pathname)) return catalog(await (await request(url,signal)).json(),url);
    if(!url.pathname.endsWith('/')) url.pathname+='/';
    const index=new URL('catalog.json',url);
    const response=await fetch(index,{signal,credentials:'omit',cache:'no-cache'});
    if(response.ok && !response.headers.get('content-type')?.includes('text/html'))
        return catalog(await response.json(),index);
    return listing(url,signal);
}

// Replace the active library only once a project has loaded successfully.
// A slow repository or bad XML must not replace a more recent selection.
export async function library(models,activate,preference,settings) {
    const select=$('scene'),panel=$('library'),address=$('libraryURL'),message=$('libraryMessage');
    function place() {
        const rect=$('libraries').getBoundingClientRect();
        panel.style.left=Math.max(10,Math.min(rect.right-panel.offsetWidth,innerWidth-panel.offsetWidth-10))+'px';
        panel.style.top=Math.min(rect.bottom+10,innerHeight-panel.offsetHeight-10)+'px';
    }
    new ResizeObserver(place).observe(panel);
    window.addEventListener('resize',place);
    const config=await (await request(configURL)).json();
    const bundled=new URL(config.catalog||'./templates/catalog.json',configURL).href;
    const mounted=models.map(model=>({path:model.name,model}));
    let active,items,current,controller,activeURL;
    shareButton(()=>({
        name:items[current].path,
        library:items[current].model || activeURL===bundled?null:activeURL,
        params:settings()
    }));
    function warn(text) {
        message.textContent=text;
        message.classList.add('invalid');
        panel.showPopover();
    }
    function populate(next) {
        const group=(label,files)=>{
            const node=document.createElement('optgroup');
            node.label=label;
            for(const file of files) {
                const option=new Option(file.path,file.path);
                mark(option,file.model?compatibility(file.model):file.hint);
                node.append(option);
            }
            return node;
        };
        items=[...next.files,...mounted];
        select.replaceChildren(group(next.name,next.files),group('Kinematics',mounted));
        $('libraryName').textContent=next.name+' · '+next.files.length+(next.files.length===1?' XML file':' XML files');
        active=next;
    }
    async function open(scan,requested,url,params,remember=false) {
        controller?.abort();
        const task=controller=new AbortController();
        const {signal}=task;
        const button=$('libraries');
        $('share').disabled=true;
        button.setAttribute('aria-busy','true');
        message.textContent=scan?'Scanning…':'Opening XML…';
        message.classList.remove('invalid');
        try {
            const next=scan?await scan(signal):active;
            const list=scan?[...next.files,...mounted]:items;
            const item=typeof requested==='number'?list[requested]:requested?template(list,requested):
                next.files.find(f=>f.path===config.defaultTemplate)||list[0];
            const scene=item.model||await readQook(await item.read(signal),item.path);
            if(signal.aborted) return;
            if(scan) {
                populate(next);
                activeURL=new URL(url,document.baseURI).href;
                address.value=url===bundled?'':url||'';
                if(remember) preference('library',url!==bundled?url:'');
            }
            current=select.selectedIndex=items.indexOf(item);
            const option=select.options[current];
            mark(option,compatibility(scene),scene.reason);
            select.dataset.compatibility=option.dataset.compatibility;
            select.title=option.title;
            message.textContent='';
            panel.hidePopover();
            try { activate(scene,params); }
            catch(e) {
                if(!params) throw e;
                activate(scene,new URLSearchParams());
                warn(e.message+' Opened the template with its default settings.');
            }
        } catch(e) {
            if(signal.aborted) return;
            if(active && !scan) {
                mark(select.options[requested],'error',e.message);
                select.selectedIndex=current;
            }
            warn(e.message==='Failed to fetch'?
                'Could not reach the server. Check the URL and cross-origin access.':e.message);
        } finally {
            if(!signal.aborted) {
                button.removeAttribute('aria-busy');
                $('share').disabled=!active;
            }
        }
    }
    const load=(url,path,params,remember=false)=>open(signal=>scanURL(url,signal),path,url,params,remember);
    select.onchange=()=>open(null,select.selectedIndex);
    $('scanLibrary').onsubmit=e=>{
        e.preventDefault();
        load(address.value.trim()||bundled,null,undefined,true);
    };
    $('examples').onclick=()=>load(bundled,null,undefined,true);
    address.placeholder=bundled;
    async function follow() {
        let link;
        try { link=readLink(location); }
        catch(e) { warn(e.message); }
        if(link) {
            // A named link must work even if the recipient last used a
            // different catalog. Only a bare visit inherits the preference.
            const url=link.library || (link.name?bundled:preference('library')) || bundled;
            address.value=url===bundled?'':url;
            await load(url,link.name,link.params);
        }
        if(active || controller?.signal.aborted) return;
        const warning=message.textContent;
        const attempted=address.value;
        await load(bundled);
        address.value=attempted;
        warn(warning);
    }
    await follow();
    window.addEventListener('hashchange',follow);
}
