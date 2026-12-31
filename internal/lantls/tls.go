package lantls

import (
	"log"
	"os"
	"os/exec"
	"path/filepath"
)

func Certificate(ip string) (string, string) {
	dir := filepath.Join("data", "tls", ip)
	if err := os.MkdirAll(dir, 0700); err != nil {
		log.Fatal(err)
	}
	cert, key := filepath.Join(dir, "cert.pem"), filepath.Join(dir, "key.pem")
	if _, err := os.Stat(key); err != nil || exec.Command("openssl", "x509", "-in", cert, "-checkend", "86400", "-noout").Run() != nil {
		cmd := exec.Command("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "90", "-keyout", key, "-out", cert, "-subj", "/CN="+ip, "-addext", "subjectAltName=IP:"+ip, "-addext", "extendedKeyUsage=serverAuth")
		if out, err := cmd.CombinedOutput(); err != nil {
			log.Fatalf("generating local certificate: %v %s", err, out)
		}
	}
	return cert, key
}
