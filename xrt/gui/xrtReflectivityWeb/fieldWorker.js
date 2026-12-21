import {readAsset} from './materials.js';
import {fieldMap} from './field.js';

let catalog;
self.onmessage = async ({data:{cfg,x,options}}) => {
    try {
        catalog ??= await (await readAsset('data/catalog.json')).json();
        const field = await fieldMap(catalog,cfg,x,options);
        postMessage(field,[field.values.buffer,field.z.buffer]);
    } catch (error) {
        postMessage({error:error.message});
    }
};
