# Goodroad — Pogoda w czasie przejazdu dla kierowców

Aplikacja webowa / **PWA** (na telefon — np. Pixel 9 Pro — oraz komputer), która wyznacza trasę samochodową i sprawdza prognozę pogody dokładnie **na godzinę przejazdu w każdym punkcie trasy**, wraz z ostrzeżeniami drogowymi, optymalizatorem godziny wyjazdu oraz obsługą **Google Maps Platform (korki na żywo)** i darmowego **OpenStreetMap**.

## Najważniejsze funkcje
- **Pogoda dopasowana do ETA**: prognoza godzinowa z europejskich modeli **Open-Meteo** (ECMWF + ICON) pobierana dla każdego odcinka dokładnie na godzinę, o której tam dotrzesz.
- **Przystanki i postoje**: dodanie postoju (np. 30 min przerwy) automatycznie przesuwa godziny prognozy dla dalszych odcinków trasy.
- **Ostrzeżenia dla kierowcy osobówki**: gołoledź / marznący deszcz, burze i grad, ulewy (ryzyko aquaplaningu), opady śniegu, gęsta mgła, silne porywy wiatru z wykrywaniem **wiatru bocznego** względem kierunku jazdy oraz opady po zmroku.
- **Optymalizator godziny wyjazdu**: porównanie 7 okien czasowych wyjazdu bez dodatkowych zapytań API — jednym kliknięciem sprawdzisz, kiedy ominiesz złą pogodę.
- **Podwójny silnik map**:
  - **OpenStreetMap + OSRM** — działa od razu za darmo, bez klucza i bez rejestracji.
  - **Google Maps Platform** — mapa Google, warstwa korków na żywo (`TrafficLayer`) oraz `Routes API` z uwzględnieniem bieżących i prognozowanych korków.
- **Współpraca z Android Auto / Pixel 9 Pro**:
  - przycisk **„Nawiguj w Google Maps”** przekazuje pełną trasę (z przystankami) do Google Maps na telefonie i Android Auto,
  - **Tryb jazdy GPS + komunikaty głosowe po polsku** (odtwarzane przez głośniki auta / Bluetooth).

## Jak uruchomić na komputerze (Windows)
1. Kliknij dwukrotnie `start_goodroad.bat` (lub uruchom w terminalu: `python server.py`).
2. Aplikacja otworzy się pod adresem `http://localhost:8080`.
3. W oknie terminala zobaczysz też adres Wi-Fi (np. `http://192.168.x.x:8080`), pod którym możesz otworzyć aplikację na telefonie w tej samej sieci.

## Jak zainstalować jako aplikację (PWA) na Pixel 9 Pro
Aby mieć pełny dostęp do GPS i instalacji PWA poza domowym Wi-Fi, wrzuć ten folder na darmowy hosting HTTPS (np. **GitHub Pages**, **Cloudflare Pages** lub **Netlify Drop** — to czyste pliki statyczne, nie wymagają budowania):
1. Otwórz adres w **Chrome** na Pixel 9 Pro.
2. Kliknij menu (⋮) → **Dodaj do ekranu głównego / Zainstaluj aplikację**.
3. Pojawi się ikona **Goodroad** działająca jak zwykła aplikacja.

## Podpięcie Google Maps Platform z twardą blokadą kosztów na 0 zł
1. Załóż projekt w [Google Cloud Console (Maps Platform)](https://console.cloud.google.com/google/maps-apis/overview).
2. Włącz usługi: **Maps JavaScript API** (10 000 darmowych otwarć/mies.) oraz **Routes API** (5 000 darmowych tras z korkami/mies.).
3. Utwórz klucz w **Credentials → API Key**.
4. **Ustaw twardy limit dzienny (0 zł)**: w **APIs & Services → Enabled APIs → [API] → Quotas** ustaw limit dzienny na maks. **100 zapytań / dzień** (max 3 000/mies. — zawsze w darmowym limicie).
5. W aplikacji Goodroad kliknij **⚙️ Google Maps**, wklej klucz i wybierz **Google Maps Platform**. Klucz zapisuje się wyłącznie lokalnie w Twojej przeglądarce.
