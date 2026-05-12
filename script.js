let html5QrCode;
let books = JSON.parse(localStorage.getItem("books")) || [];

const EMPTY_BOOK = {
  ISBN: "",
  Titolo: "",
  Autore: "",
  Genere: "",
  Abstract: "",
  Pagine: "",
  Lingua: "",
  Editore: "",
  Luogo: "",
  Data: ""
};

const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const manualBtn = document.getElementById("manualBtn");
const exportBtn = document.getElementById("exportBtn");
const clearBtn = document.getElementById("clearBtn");
const statusText = document.getElementById("status");
const tableBody = document.querySelector("#booksTable tbody");

renderTable();

startBtn.addEventListener("click", startScanner);
stopBtn.addEventListener("click", stopScanner);
manualBtn.addEventListener("click", searchManualISBN);
exportBtn.addEventListener("click", exportExcel);
clearBtn.addEventListener("click", clearBooks);

async function startScanner() {
  try {
    html5QrCode = new Html5Qrcode("reader");

    const config = {
      fps: 10,
      qrbox: { width: 280, height: 170 },
      formatsToSupport: [
        Html5QrcodeSupportedFormats.EAN_13,
        Html5QrcodeSupportedFormats.EAN_8,
        Html5QrcodeSupportedFormats.UPC_A,
        Html5QrcodeSupportedFormats.UPC_E
      ]
    };

    await html5QrCode.start(
      { facingMode: "environment" },
      config,
      async (decodedText) => {
        const isbn = normalizeISBN(decodedText);

        if (isbn) {
          statusText.textContent = `ISBN rilevato: ${isbn}`;
          await stopScanner();
          await fetchBookData(isbn);
        }
      }
    );

    statusText.textContent = "Fotocamera attiva. Inquadra il codice ISBN.";
  } catch (error) {
    statusText.textContent = "Errore: impossibile avviare la fotocamera.";
    console.error(error);
  }
}

async function stopScanner() {
  if (html5QrCode) {
    try {
      await html5QrCode.stop();
      await html5QrCode.clear();
      statusText.textContent = "Fotocamera fermata.";
    } catch (error) {
      console.warn(error);
    }
  }
}

function searchManualISBN() {
  const raw = document.getElementById("manualIsbn").value;
  const isbn = normalizeISBN(raw);

  if (!isbn) {
    statusText.textContent = "Inserisci un ISBN valido.";
    return;
  }

  fetchBookData(isbn);
  document.getElementById("manualIsbn").value = "";
}

function cleanISBN(value) {
  return String(value || "")
    .replace(/[^0-9Xx]/g, "")
    .toUpperCase();
}

function normalizeISBN(value) {
  let code = cleanISBN(value);

  if (code.length > 13) {
    const match = code.match(/(978|979)\d{10}/);
    if (match) code = match[0];
  }

  if (code.length === 13 && isValidISBN13(code)) return code;
  if (code.length === 10 && isValidISBN10(code)) return code;

  return "";
}

function isValidISBN13(isbn) {
  if (!/^\d{13}$/.test(isbn)) return false;

  let sum = 0;

  for (let i = 0; i < 12; i++) {
    sum += Number(isbn[i]) * (i % 2 === 0 ? 1 : 3);
  }

  const check = (10 - (sum % 10)) % 10;
  return check === Number(isbn[12]);
}

function isValidISBN10(isbn) {
  if (!/^\d{9}[\dX]$/.test(isbn)) return false;

  let sum = 0;

  for (let i = 0; i < 10; i++) {
    const value = isbn[i] === "X" ? 10 : Number(isbn[i]);
    sum += value * (10 - i);
  }

  return sum % 11 === 0;
}

function isbn13To10(isbn13) {
  if (!isbn13.startsWith("978")) return "";

  const core = isbn13.substring(3, 12);
  let sum = 0;

  for (let i = 0; i < 9; i++) {
    sum += Number(core[i]) * (10 - i);
  }

  const check = 11 - (sum % 11);
  const finalCheck = check === 10 ? "X" : check === 11 ? "0" : String(check);

  return core + finalCheck;
}

function isbn10To13(isbn10) {
  const core = "978" + isbn10.substring(0, 9);
  let sum = 0;

  for (let i = 0; i < 12; i++) {
    sum += Number(core[i]) * (i % 2 === 0 ? 1 : 3);
  }

  const check = (10 - (sum % 10)) % 10;
  return core + check;
}

function getISBNVariants(isbn) {
  const variants = new Set();
  variants.add(isbn);

  if (isbn.length === 13) {
    const isbn10 = isbn13To10(isbn);
    if (isbn10) variants.add(isbn10);
  }

  if (isbn.length === 10) {
    const isbn13 = isbn10To13(isbn);
    if (isbn13) variants.add(isbn13);
  }

  return Array.from(variants);
}

async function fetchBookData(isbn) {
  isbn = normalizeISBN(isbn);

  if (!isbn) {
    statusText.textContent = "ISBN non valido.";
    return;
  }

  if (books.some(book => getISBNVariants(book.ISBN).includes(isbn))) {
    statusText.textContent = "Questo libro è già presente nella lista.";
    return;
  }

  statusText.textContent = `Cerco i dati del libro con ISBN ${isbn}...`;

  const variants = getISBNVariants(isbn);
  let book = createEmptyBook(isbn);

  for (const code of variants) {
    const sources = await Promise.all([
      searchGoogleBooksPrecise(code, variants),
      searchOpenLibraryIsbnApi(code),
      searchOpenLibraryBooksApi(code),
      searchOpenLibrarySearchApi(code)
    ]);

    sources.forEach(sourceBook => {
      book = mergeBookData(book, sourceBook);
    });

    if (isBookCompleteEnough(book)) break;
  }

  if (!hasUsefulBookData(book)) {
    statusText.textContent = "Libro non trovato online. Puoi completarlo manualmente.";
  } else {
    book.ISBN = isbn;
    statusText.textContent = book.Abstract
      ? `Libro trovato: ${book.Titolo || "senza titolo"}`
      : `Libro trovato: ${book.Titolo || "senza titolo"}. Abstract non disponibile nelle fonti consultate.`;
  }

  books.push(book);
  saveBooks();
  renderTable();
}

function createEmptyBook(isbn = "") {
  return { ...EMPTY_BOOK, ISBN: isbn };
}

function mergeBookData(base, extra) {
  if (!extra) return base;

  const merged = { ...base };

  Object.keys(EMPTY_BOOK).forEach(field => {
    const currentValue = normalizeFieldValue(merged[field]);
    const nextValue = normalizeFieldValue(extra[field]);

    if (!currentValue && nextValue) {
      merged[field] = nextValue;
    }
  });

  return merged;
}

function normalizeFieldValue(value) {
  return String(value ?? "").trim();
}

function hasUsefulBookData(book) {
  return Boolean(book && (book.Titolo || book.Autore || book.Editore || book.Abstract));
}

function isBookCompleteEnough(book) {
  return Boolean(book.Titolo && book.Autore && book.Abstract && book.Editore);
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return null;
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

function readOpenLibraryText(value) {
  if (!value) return "";
  return typeof value === "string" ? value : value.value || "";
}

function cleanText(value) {
  const container = document.createElement("div");
  container.innerHTML = String(value || "");

  return (container.textContent || container.innerText || "")
    .replace(/\s+/g, " ")
    .trim();
}

function joinUnique(values, limit = 12) {
  const cleaned = values
    .flat()
    .map(value => normalizeFieldValue(value))
    .filter(Boolean);

  return Array.from(new Set(cleaned)).slice(0, limit).join(", ");
}

async function searchGoogleBooksPrecise(isbn, acceptedIsbns = [isbn]) {
  try {
    const queries = [
      `isbn:${isbn}`,
      `ISBN:${isbn}`
    ];

    for (const q of queries) {
      const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=10`;
      const data = await fetchJson(url);

      if (!data?.items || data.items.length === 0) continue;

      const exact = data.items.find(item => {
        const ids = item.volumeInfo.industryIdentifiers || [];
        return ids.some(id => acceptedIsbns.includes(cleanISBN(id.identifier)));
      });

      if (exact) {
        return normalizeBookFromGoogle(exact.volumeInfo, isbn);
      }
    }

    return null;
  } catch (error) {
    console.error("Errore Google Books preciso:", error);
    return null;
  }
}

function normalizeBookFromGoogle(info, isbn) {
  return {
    ISBN: isbn,
    Titolo: info.title || "",
    Autore: info.authors ? info.authors.join(", ") : "",
    Genere: info.categories ? info.categories.join(", ") : "",
    Abstract: cleanText(info.description),
    Pagine: info.pageCount || "",
    Lingua: info.language || "",
    Editore: info.publisher || "",
    Luogo: "",
    Data: info.publishedDate || ""
  };
}

async function searchOpenLibraryBooksApi(isbn) {
  try {
    const url = `https://openlibrary.org/api/books?bibkeys=ISBN:${encodeURIComponent(isbn)}&jscmd=data&format=json`;
    const data = await fetchJson(url);

    const key = `ISBN:${isbn}`;
    if (!data?.[key]) return null;

    const info = data[key];

    return {
      ISBN: isbn,
      Titolo: info.title || "",
      Autore: info.authors ? info.authors.map(a => a.name).join(", ") : "",
      Genere: info.subjects ? info.subjects.map(s => s.name).join(", ") : "",
      Abstract: cleanText(readOpenLibraryText(info.notes) || readOpenLibraryText(info.excerpts?.[0]?.text)),
      Pagine: info.number_of_pages || "",
      Lingua: "",
      Editore: info.publishers ? info.publishers.map(p => p.name).join(", ") : "",
      Luogo: info.publish_places ? info.publish_places.map(p => p.name).join(", ") : "",
      Data: info.publish_date || ""
    };
  } catch (error) {
    console.error("Errore Open Library Books API:", error);
    return null;
  }
}

async function searchOpenLibraryIsbnApi(isbn) {
  try {
    const url = `https://openlibrary.org/isbn/${encodeURIComponent(isbn)}.json`;
    const data = await fetchJson(url);
    if (!data) return null;

    const workData = data.works?.[0]?.key
      ? await fetchOpenLibraryWork(data.works[0].key)
      : null;

    const authorNames = await fetchOpenLibraryAuthorNames(data.authors);

    return {
      ISBN: isbn,
      Titolo: data.title || "",
      Autore: authorNames,
      Genere: joinUnique([data.subjects || [], workData?.subjects || []]),
      Abstract: cleanText(readOpenLibraryText(data.description) || readOpenLibraryText(workData?.description)),
      Pagine: data.number_of_pages || "",
      Lingua: data.languages
        ? data.languages.map(l => l.key.replace("/languages/", "")).join(", ")
        : "",
      Editore: data.publishers ? data.publishers.join(", ") : "",
      Luogo: data.publish_places ? data.publish_places.join(", ") : "",
      Data: data.publish_date || ""
    };
  } catch (error) {
    console.error("Errore Open Library ISBN API:", error);
    return null;
  }
}

async function searchOpenLibrarySearchApi(isbn) {
  try {
    const url = `https://openlibrary.org/search.json?isbn=${encodeURIComponent(isbn)}`;
    const data = await fetchJson(url);

    if (!data?.docs || data.docs.length === 0) return null;

    const info = data.docs[0];
    const workData = info.key ? await fetchOpenLibraryWork(info.key) : null;

    return {
      ISBN: isbn,
      Titolo: info.title || "",
      Autore: info.author_name ? info.author_name.join(", ") : "",
      Genere: joinUnique([info.subject || [], workData?.subjects || []], 10),
      Abstract: cleanText(readOpenLibraryText(workData?.description)),
      Pagine: info.number_of_pages_median || "",
      Lingua: info.language ? info.language.join(", ") : "",
      Editore: info.publisher ? info.publisher[0] : "",
      Luogo: info.publish_place ? info.publish_place.join(", ") : "",
      Data: info.first_publish_year || ""
    };
  } catch (error) {
    console.error("Errore Open Library Search API:", error);
    return null;
  }
}

async function fetchOpenLibraryWork(key) {
  try {
    if (!key) return null;
    const cleanKey = key.endsWith(".json") ? key : `${key}.json`;
    return await fetchJson(`https://openlibrary.org${cleanKey}`);
  } catch (error) {
    console.error("Errore Open Library Work API:", error);
    return null;
  }
}

async function fetchOpenLibraryAuthorNames(authors = []) {
  try {
    const authorKeys = authors
      .map(author => author.key)
      .filter(Boolean)
      .slice(0, 4);

    const authorData = await Promise.all(
      authorKeys.map(key => fetchJson(`https://openlibrary.org${key}.json`))
    );

    return authorData
      .filter(Boolean)
      .map(author => author.name)
      .filter(Boolean)
      .join(", ");
  } catch (error) {
    console.error("Errore Open Library Author API:", error);
    return "";
  }
}

function renderTable() {
  tableBody.innerHTML = "";

  books.forEach((book, index) => {
    const row = document.createElement("tr");

    row.innerHTML = `
      ${editableCell(index, "ISBN", book.ISBN)}
      ${editableCell(index, "Titolo", book.Titolo)}
      ${editableCell(index, "Autore", book.Autore)}
      ${editableCell(index, "Genere", book.Genere)}
      ${editableTextarea(index, "Abstract", book.Abstract)}
      ${editableCell(index, "Pagine", book.Pagine)}
      ${editableCell(index, "Lingua", book.Lingua)}
      ${editableCell(index, "Editore", book.Editore)}
      ${editableCell(index, "Luogo", book.Luogo)}
      ${editableCell(index, "Data", book.Data)}
      <td><button class="delete-btn" onclick="deleteBook(${index})">Elimina</button></td>
    `;

    tableBody.appendChild(row);
  });
}

function editableCell(index, field, value) {
  return `
    <td>
      <input 
        value="${escapeHtml(value)}" 
        onchange="updateBook(${index}, '${field}', this.value)"
      />
    </td>
  `;
}

function editableTextarea(index, field, value) {
  return `
    <td>
      <textarea onchange="updateBook(${index}, '${field}', this.value)">${escapeHtml(value)}</textarea>
    </td>
  `;
}

function updateBook(index, field, value) {
  books[index][field] = value;
  saveBooks();
}

function deleteBook(index) {
  books.splice(index, 1);
  saveBooks();
  renderTable();
}

function clearBooks() {
  if (confirm("Vuoi davvero svuotare tutta la lista?")) {
    books = [];
    saveBooks();
    renderTable();
    statusText.textContent = "Lista svuotata.";
  }
}

function saveBooks() {
  localStorage.setItem("books", JSON.stringify(books));
}

function exportExcel() {
  if (books.length === 0) {
    statusText.textContent = "Non ci sono libri da esportare.";
    return;
  }

  const worksheet = XLSX.utils.json_to_sheet(books);
  const workbook = XLSX.utils.book_new();

  XLSX.utils.book_append_sheet(workbook, worksheet, "Libri Biblioteca");
  XLSX.writeFile(workbook, "catalogo_libri.xlsx");

  statusText.textContent = "File Excel generato.";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
