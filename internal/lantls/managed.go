package lantls

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"time"
)

// LocalPair reuses a single private PEM file so a replacement is atomic.
func LocalPair(dir string, ip net.IP) (tls.Certificate, error) {
	path := filepath.Join(dir, ip.String()+".pem")
	if pair, e := tls.LoadX509KeyPair(path, path); e == nil && pair.Leaf != nil && pair.Leaf.VerifyHostname(ip.String()) == nil && time.Until(pair.Leaf.NotAfter) > 24*time.Hour {
		return pair, nil
	}
	var empty tls.Certificate
	if e := os.MkdirAll(dir, 0700); e != nil {
		return empty, e
	}
	key, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if e != nil {
		return empty, e
	}
	serial, e := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if e != nil {
		return empty, e
	}
	now := time.Now()
	cert := x509.Certificate{SerialNumber: serial, NotBefore: now.Add(-time.Hour), NotAfter: now.Add(90 * 24 * time.Hour), IPAddresses: []net.IP{ip}, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, e := x509.CreateCertificate(rand.Reader, &cert, &cert, &key.PublicKey, key)
	if e != nil {
		return empty, e
	}
	raw, e := x509.MarshalECPrivateKey(key)
	if e != nil {
		return empty, e
	}
	data := append(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: raw})...)
	if e = os.WriteFile(path+".tmp", data, 0600); e != nil {
		return empty, e
	}
	if e = os.Rename(path+".tmp", path); e != nil {
		return empty, e
	}
	return tls.X509KeyPair(data, data)
}
