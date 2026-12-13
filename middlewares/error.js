import path from "path";
import { fileURLToPath } from "url";

const errorPage = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "404.html");

const error = {
    c404: (req, res) => {
        res.status(404).sendFile(errorPage);
    },
    c500: (req, res, err) => {
        console.error(err);
        // The static error page reads title and reason from the query string
        const params = new URLSearchParams({ title: "Error 500", reason: "Error interno del servidor" });
        res.redirect(`/404.html?${params}`);
    }
}

export default error;
