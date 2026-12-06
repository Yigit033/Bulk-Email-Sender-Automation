"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Loader2, Mail, CheckCircle2, XCircle, Upload } from "lucide-react";
import { API_BASE_URL } from "@/app/api/config";

interface EmailResult {
  email: string;
  success: boolean;
  message: string;
}

interface EmailResponse {
  total: number;
  successful: number;
  failed: number;
  results: EmailResult[];
}

export function EmailSenderForm() {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [recipients, setRecipients] = useState("");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<EmailResponse | null>(null);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [duplicateInfo, setDuplicateInfo] = useState<string>("");
  const [excelRows, setExcelRows] = useState<string[][]>([]);
  const [emailColumn, setEmailColumn] = useState(0);
  const [nameColumn, setNameColumn] = useState(1);
  const [skipHeader, setSkipHeader] = useState(false);
  const [buttonText, setButtonText] = useState("Google Play'de inceleyin");
  const [buttonUrl, setButtonUrl] = useState("https://play.google.com/store/apps/details?id=com.yigit033.matematikmacarasi");
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [mode, setMode] = useState<"text" | "html">("text");
  const [htmlTemplate, setHtmlTemplate] = useState("");
  const isHtml = mode === "html";

  const firstRecipient = recipients.split("\n").find(line => line.trim()) || "";
  const previewName = firstRecipient.split(";").slice(1).join(";").trim() || "[isim]";
  const previewSubject = subject.replaceAll("{{isim}}", previewName);
  const previewBody = body.replaceAll("{{isim}}", previewName);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/preview-email`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(isHtml
            ? { subject: previewSubject, html_template: htmlTemplate || "<p style=\"font-family:Arial;color:#888\">HTML şablonunuzu yapıştırın veya yükleyin.</p>", name: previewName }
            : { subject: previewSubject, body: previewBody, button_text: buttonText, button_url: buttonUrl.trim() || null }),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(isHtml ? "Önizleme oluşturulamadı." : "Buton metnini ve http veya https ile başlayan bağlantıyı kontrol edin.");
        const data = await response.json();
        setPreviewHtml(data.html);
        setPreviewError("");
      } catch (err) {
        if (controller.signal.aborted) return;
        setPreviewHtml("");
        setPreviewError(err instanceof TypeError ? "Önizleme için arka uca bağlanılamadı." : err instanceof Error ? err.message : "Önizleme oluşturulamadı.");
      }
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [previewSubject, previewBody, buttonText, buttonUrl, isHtml, htmlTemplate, previewName]);

  const handleHtmlFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const text = await file.text();
    setHtmlTemplate(text);
    // Use the template's <title> as the subject when none was entered yet.
    const title = new DOMParser().parseFromString(text, "text/html").title.trim();
    if (title && !subject.trim()) setSubject(title);
  };

  const applyColumns = (rows: string[][], emailCol: number, nameCol: number, skip: boolean) => {
    setRecipients(rows.slice(skip ? 1 : 0)
      .filter(row => row[emailCol]?.trim())
      .map(row => `${row[emailCol]?.trim() || ""}; ${row[nameCol]?.trim() || ""}`)
      .join("\n"));
  };

  const validateEmail = (email: string) => {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Allow selecting the same file again after a failed upload.
    e.target.value = "";

    if (!file.name.toLowerCase().endsWith('.xlsx')) {
      setError("Lütfen .xlsx biçiminde bir Excel dosyası yükleyin");
      return;
    }

    setUploading(true);
    setError("");

    try {
      const formData = new FormData();
      formData.append('file', file);

      const response = await fetch(`${API_BASE_URL}/upload-excel`, {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.detail || "Failed to upload Excel file");
      }

      const data = await response.json();
      const rows: string[][] = data.rows;
      setExcelRows(rows);
      applyColumns(rows, emailColumn, nameColumn, skipHeader);
      setError(""); // Clear any previous errors
      
    } catch (err) {
      setError(err instanceof TypeError ? `Sunucuya bağlanılamadı (${API_BASE_URL}). Arka ucun çalıştığını kontrol edin.` : err instanceof Error ? err.message : "An error occurred");
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setResults(null);
    setDuplicateInfo("");

    // Get unique emails (case-insensitive)
    const recipientList = recipients
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [email, ...name] = line.split(";");
        return { email: email.trim().toLowerCase(), name: name.join(";").trim() };
      });
    
    // Remove duplicates (case-insensitive comparison)
    const uniqueRecipients = Array.from(new Map(recipientList.map(recipient => [recipient.email, recipient])).values());

    if (new Set(recipientList.map(r => r.email)).size !== recipientList.length &&
        recipientList.some(r => recipientList.some(other => other.email === r.email && other.name !== r.name))) {
      setError("Aynı e-posta adresi için farklı isimler var. Lütfen alıcı listesini düzeltin.");
      return;
    }

    if (uniqueRecipients.length === 0) {
      setError("Please enter at least one recipient email address");
      return;
    }

    const invalidEmails = uniqueRecipients.map(r => r.email).filter((email) => !validateEmail(email));
    if (invalidEmails.length > 0) {
      setError(`Invalid email addresses: ${invalidEmails.join(", ")}`);
      return;
    }

    // Show info if duplicates were removed
    if (recipientList.length > uniqueRecipients.length) {
      const removedCount = recipientList.length - uniqueRecipients.length;
      setDuplicateInfo(`${removedCount} duplicate email address removed`);
    } else {
      setDuplicateInfo("");
    }

    if (!subject.trim()) {
      setError("Please enter a subject");
      return;
    }

    if (isHtml ? !htmlTemplate.trim() : !body.trim()) {
      setError(isHtml ? "Lütfen bir HTML şablon yapıştırın veya yükleyin" : "Please enter a message");
      return;
    }

    if (!isHtml && Boolean(buttonText.trim()) !== Boolean(buttonUrl.trim())) {
      setError("Buton metnini ve bağlantısını birlikte girin veya ikisini de boş bırakın.");
      return;
    }
    if (!isHtml && buttonUrl.trim()) {
      try {
        const url = new URL(buttonUrl);
        if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
      } catch {
        setError("Geçerli bir http veya https buton bağlantısı girin.");
        return;
      }
    }

    if ((subject.includes("{{isim}}") || (isHtml ? htmlTemplate : body).includes("{{isim}}")) && uniqueRecipients.some(r => !r.name)) {
      setError("{{isim}} kullanmak için her e-posta adresinin yanına noktalı virgülle ayrılmış bir isim girin.");
      return;
    }

    setLoading(true);

    try {
      const response = await fetch(`${API_BASE_URL}/send-emails`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          subject,
          body: isHtml ? "" : body,
          button_text: isHtml ? "" : buttonText.trim(),
          button_url: isHtml ? null : buttonUrl.trim() || null,
          html_template: isHtml ? htmlTemplate : "",
          recipients: uniqueRecipients,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.detail || "Failed to send emails");
      }

      const data: EmailResponse = await response.json();
      setResults(data);

      if (data.successful === data.total) {
        setSubject("");
        setBody("");
        setRecipients("");
        setExcelRows([]);
      }
    } catch (err) {
      setError(err instanceof TypeError ? `Sunucu bağlantısı kesildi (${API_BASE_URL}). Bazı e-postalar gönderilmiş olabilir; tekrar denemeden önce Resend sonuçlarını kontrol edin.` : err instanceof Error ? err.message : "An error occurred");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Mail className="h-5 w-5" />
            Send Bulk Emails
          </CardTitle>
          <CardDescription>
            Send the same email to multiple recipients individually. Each email is sent separately.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="subject">Subject</Label>
              <Input
                id="subject"
                type="text"
                placeholder="Enter email subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                disabled={loading}
              />
            </div>

            <div className="inline-flex rounded-lg border p-1" role="tablist" aria-label="İçerik türü">
              {([["text", "Metin (hazır şablon)"], ["html", "Kendi HTML şablonum"]] as const).map(([value, label]) => (
                <button key={value} type="button" role="tab" aria-selected={mode === value} disabled={loading}
                  onClick={() => setMode(value)}
                  className={`rounded-md px-3 py-1.5 text-sm transition-colors ${mode === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                  {label}
                </button>
              ))}
            </div>

            {isHtml ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="html-template">HTML şablon</Label>
                <Input type="file" accept=".html,.htm,text/html" onChange={handleHtmlFile} disabled={loading} className="hidden" id="html-upload" />
                <Label htmlFor="html-upload" className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm hover:bg-gray-50">
                  <Upload className="h-4 w-4" /> .html dosyası yükle
                </Label>
              </div>
              <Textarea
                id="html-template"
                placeholder={"<!doctype html>\n<html>...\n  Sayın {{isim}},\n...</html>"}
                value={htmlTemplate}
                onChange={(e) => setHtmlTemplate(e.target.value)}
                disabled={loading}
                rows={12}
                className="resize-y font-mono text-xs"
                spellCheck={false}
              />
              <p className="text-sm text-muted-foreground">Şablon olduğu gibi gönderilir; yalnızca {"{{isim}}"} her alıcının adıyla doldurulur. Düz metin sürümü otomatik oluşturulur. Dosyadaki {"<title>"}, konu boşsa konuya yazılır.</p>
            </div>
            ) : (<>
            <div className="space-y-2">
              <Label htmlFor="body">Message</Label>
              <Textarea
                id="body"
                placeholder={"Sayın {{isim}} Yetkilileri,\n\nİlk paragrafınız...\n\n- Öne çıkan özellik\n- Bir başka özellik\n\nSaygılarımızla,\nAdınız Soyadınız\nUnvanınız · Ayware Technologies"}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                disabled={loading}
                rows={12}
                className="resize-y"
              />
              <p className="text-sm text-muted-foreground">Kişiselleştirmek için konu veya mesajda {"{{isim}}"} kullanın. Konu, e-postada büyük başlık olarak görünür.</p>
              <ul className="grid gap-x-4 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2">
                <li><span className="font-mono">Sayın …,</span> ilk satır → zarif selamlama</li>
                <li>Boş satır → yeni paragraf</li>
                <li><span className="font-mono">- madde</span> veya <span className="font-mono">1. madde</span> → şık liste</li>
                <li><span className="font-mono">**kalın**</span> → vurgu, <span className="font-mono"># Başlık</span> → ara başlık</li>
                <li><span className="font-mono">Saygılarımızla,</span> sonrası → imza bloğu</li>
                <li>https:// bağlantıları otomatik linklenir</li>
              </ul>
            </div>

            <div className="space-y-3 rounded-lg border p-4">
              <div>
                <Label htmlFor="button-text">Bağlantı düğmesi</Label>
                <p className="mt-1 text-sm text-muted-foreground">İsteğe bağlıdır; düğmeyi kaldırmak için iki alanı da boş bırakın.</p>
              </div>
              <Input id="button-text" aria-label="Düğme metni" placeholder="Düğme metni" value={buttonText} onChange={e => setButtonText(e.target.value)} disabled={loading} />
              <Input id="button-url" aria-label="Düğme bağlantısı" type="url" placeholder="https://..." value={buttonUrl} onChange={e => setButtonUrl(e.target.value)} disabled={loading} />
            </div>
            </>)}

            <div className="space-y-2">
              <Label htmlFor="recipients">Recipients</Label>
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Textarea
                    id="recipients"
                    placeholder={"okul@example.com; Okyanus Okulları\niletisim@example.com; Örnek Okulu"}
                    value={recipients}
                    onChange={(e) => setRecipients(e.target.value)}
                    disabled={loading || uploading}
                    rows={6}
                    className="resize-none font-mono text-sm"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Input
                    type="file"
                    accept=".xlsx"
                    onChange={handleFileUpload}
                    disabled={loading || uploading}
                    className="hidden"
                    id="excel-upload"
                  />
                  <Label
                    htmlFor="excel-upload"
                    className="flex items-center gap-2 cursor-pointer px-4 py-2 border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {uploading ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Uploading...</span>
                      </>
                    ) : (
                      <>
                        <Upload className="h-4 w-4" />
                        <span>Upload Excel File</span>
                      </>
                    )}
                  </Label>
                  {recipients && (
                    <span className="text-sm text-muted-foreground">
                      ({recipients.split('\n').filter(e => e.trim()).length} recipients)
                    </span>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">
                  Her satıra e-posta; isim yazın veya .xlsx dosyası yükleyin. İsim kullanmadan yalnızca e-posta da girebilirsiniz.
                </p>
                {excelRows.length > 0 && (
                  <div className="space-y-2 rounded-md border p-3 text-sm">
                    <p>Excel sütunlarını seçin (ilk çalışma sayfası):</p>
                    <label className="block">E-posta sütunu: {" "}
                      <select value={emailColumn} onChange={e => { const col = Number(e.target.value); setEmailColumn(col); applyColumns(excelRows, col, nameColumn, skipHeader); }}>
                        {Array.from({ length: Math.max(...excelRows.map(row => row.length)) }, (_, i) => <option key={i} value={i}>Sütun {i + 1}</option>)}
                      </select>
                    </label>
                    <label className="block">İsim sütunu: {" "}
                      <select value={nameColumn} onChange={e => { const col = Number(e.target.value); setNameColumn(col); applyColumns(excelRows, emailColumn, col, skipHeader); }}>
                        {Array.from({ length: Math.max(2, ...excelRows.map(row => row.length)) }, (_, i) => <option key={i} value={i}>Sütun {i + 1}</option>)}
                      </select>
                    </label>
                    <label className="block"><input type="checkbox" checked={skipHeader} onChange={e => { setSkipHeader(e.target.checked); applyColumns(excelRows, emailColumn, nameColumn, e.target.checked); }} /> İlk satır başlık</label>
                    <p>Sütun seçimi alıcı listesini yeniden oluşturur. Göndermeden önce listeyi kontrol edin.</p>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-3 rounded-lg border p-4">
              <div>
                <p className="font-medium">E-posta önizlemesi</p>
                <p className="mt-1 text-sm text-muted-foreground">{firstRecipient ? "İlk alıcının ismi kullanılıyor." : "Alıcı eklediğinizde ilk alıcının ismi gösterilir."} Görünüm e-posta uygulamasına göre değişebilir.</p>
              </div>
              <div className="text-sm"><span className="text-muted-foreground">Konu: </span>{previewSubject || "Konu henüz girilmedi"}</div>
              {previewError ? <p className="text-sm text-destructive" role="alert">{previewError}</p> : previewHtml ? (
                <iframe title="E-posta önizlemesi" sandbox="" srcDoc={previewHtml} className="h-[820px] w-full rounded-md border bg-white" />
              ) : <p className="text-sm text-muted-foreground">Önizleme hazırlanıyor...</p>}
            </div>

            {error && (
              <Alert variant="destructive">
                <XCircle className="h-4 w-4" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {duplicateInfo && (
              <Alert>
                <AlertDescription className="text-blue-700">{duplicateInfo} ✨</AlertDescription>
              </Alert>
            )}

            <Button type="submit" disabled={loading} className="w-full">
              {loading ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Sending Emails...
                </>
              ) : (
                <>
                  <Mail className="mr-2 h-4 w-4" />
                  Send Emails
                </>
              )}
            </Button>
          </form>
        </CardContent>
      </Card>

      {results && (
        <Card>
          <CardHeader>
            <CardTitle>Results</CardTitle>
            <CardDescription>
              {results.successful} of {results.total} emails sent successfully
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {results.results.map((result, index) => (
                <div
                  key={index}
                  className="flex items-start gap-3 rounded-lg border p-3"
                >
                  {result.success ? (
                    <CheckCircle2 className="h-5 w-5 text-green-600 mt-0.5 flex-shrink-0" />
                  ) : (
                    <XCircle className="h-5 w-5 text-red-600 mt-0.5 flex-shrink-0" />
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-sm break-all">{result.email}</p>
                    <p className="text-sm text-muted-foreground">{result.message}</p>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
