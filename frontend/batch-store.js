let database;

function openDatabase() {
  if (database) return database;
  database = new Promise((resolve,reject) => {
    const request = indexedDB.open('folio-cover-batches',1);
    request.onupgradeneeded = () => request.result.createObjectStore('drafts');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => {
    database = undefined;
    throw error;
  });
  return database;
}

async function useStore(mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve,reject) => {
    const transaction = db.transaction('drafts',mode);
    const request = operation(transaction.objectStore('drafts'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error || new Error('Batch storage was interrupted.'));
  });
}

export const readBatch = owner => useStore('readonly',store => store.get(owner));
export const writeBatch = (owner,batch) => useStore('readwrite',store => store.put(batch,owner));
export const removeBatch = owner => useStore('readwrite',store => store.delete(owner));
